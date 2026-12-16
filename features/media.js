import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import Gio from 'gi://Gio';
import GdkPixbuf from 'gi://GdkPixbuf';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import Pango from 'gi://Pango';
import Shell from 'gi://Shell';
import St from 'gi://St';
import Soup from 'gi://Soup?version=3.0';
import Cairo from 'cairo';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as Signals from 'resource:///org/gnome/shell/misc/signals.js';
import * as Volume from 'resource:///org/gnome/shell/ui/status/volume.js';
import {adjustAnimationTime} from 'resource:///org/gnome/shell/misc/animationUtils.js';
import {MprisSource} from 'resource:///org/gnome/shell/ui/mpris.js';
import {Slider} from 'resource:///org/gnome/shell/ui/slider.js';
import {appIcon as applicationIcon} from '../lib/appIconOverrides.js';
import {currentApp} from '../lib/appIdentity.js';
import {placeInStatusArea} from '../lib/panelOrder.js';
import {audioDeviceName, streamPort} from '../lib/audioDevice.js';
import {cubicBezier, setTimelineBezier} from '../lib/easing.js';
import {addSoftShadow, removeSoftShadow} from '../lib/softShadow.js';
import {animationsEnabled as mediaAnimationsEnabled} from '../lib/titlePan.js';
import {LabelMarquee} from '../lib/labelMarquee.js';
import {syncTextAlignment, textIsRtl} from '../lib/textDirection.js';
import {RevealBounds, RoundedBoxClip} from '../lib/roundedClip.js';
import {stableTree} from '../lib/a11y.js';
import {animationElapsed, scaleStiffness, motionTime, easeActor, STANDARD, STANDARD_ACCELERATE, STANDARD_DECELERATE} from '../lib/motion.js';
import {Hct} from '../lib/material-color-utilities/hct/hct.js';
import {SchemeTonalSpot} from '../lib/material-color-utilities/scheme/scheme_tonal_spot.js';
import {isHiddenPlayerWindow} from '../lib/hiddenWindows.js';
import {cancelImage, decodeImage} from '../lib/widgets/imageData.js';
import {quantizePixbuf, seedColors} from '../lib/widgets/imagePalette.js';
import {imageInfoFallback, pixbufFromImage, samplePixbufFallback, streamPixbufFallback, withImageFallback}
    from '../lib/widgets/imagePixbuf.js';

export {rubberBandPosition, scrollVelocity, projectPosition, mediaAnimationsEnabled, STANDARD_DECELERATE};

const MPRIS_PATH = '/org/mpris/MediaPlayer2';
const MPRIS_PLAYER = 'org.mpris.MediaPlayer2.Player';
const TICK_MS = 250;
const MEDIA_CARD_WIDTH = 400;
const MEDIA_CARD_HEIGHT = 200;
const SLIVER_WIDTH = 40;
const SLIVER_GAP = 8;
const MEDIA_CARD_MIN_WIDTH = MEDIA_CARD_WIDTH - 2 * (SLIVER_WIDTH + SLIVER_GAP);
// AOSP SquigglyProgress.kt and dimens.xml @android13-release (Apache-2.0).
const SEEK_WAVELENGTH = 20;
const SEEK_AMPLITUDE = 1.5;
const SEEK_PERIOD_MS = 2500;
const SEEK_STIFFNESS = 1500;
const PLAY_BUMP_MS = 250;
const RIPPLE_MS = 1500;
const rippleSize = cubicBezier(0.2, 0, 0, 1);
// The top bar pill's fade as a player appears or the last one closes.
const PILL_FADE_MS = 150;
const PILL_HIDE_DELAY_MS = 1000;
// Browsers don't expose picture-in-picture over MPRIS, so the button sends their shortcut.
// Chromium-based browsers need Google's "Picture-in-Picture Extension", which binds Alt+P.
const FIREFOX = /firefox|librewolf|waterfox|zen/i;
const CHROMIUM = /chrom|brave|vivaldi|edge|opera/i;
const PIP_SHORTCUTS = [
    [FIREFOX, [Clutter.KEY_Control_L, Clutter.KEY_Shift_L, Clutter.KEY_bracketright]],
    [CHROMIUM, [Clutter.KEY_Alt_L, Clutter.KEY_p]],
];
const PIP_EXTENSION = 'hkgfoiooedgoejojocmhlaklaeopbecg';
// Chromium's tab search, used to bring a background tab forward.
const TAB_SEARCH = [Clutter.KEY_Control_L, Clutter.KEY_Shift_L, Clutter.KEY_a];
const TAB_SEARCH_CHARS = 40;
const FOCUS_TIMEOUT_MS = 1500;
const TAB_SEARCH_DELAY_MS = 350;
const SHORTCUT_SETTLE_MS = 400;
const SHORTCUT_KEY_DELAY_MS = 30;
const PIP_ICON = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent()
    .resolve_relative_path('icons/pip-symbolic.svg');

// Art narrower than this, in pixels, would look blocky stretched across the card at 2x scale,
// so it's smoothly upscaled to this width instead.
const SHARP_ART_WIDTH = 720;
// Art narrower than this is too soft to pass as a photo even upscaled, so like Android's
// media player it becomes a deliberate wash of its colors instead: shrunk to BLUR_WIDTH,
// box blurred, then stretched back out.
const BLURRED_ART_WIDTH = 300;
const BLUR_WIDTH = 32;
const BLUR_RADIUS = 2;
const BLUR_PASSES = 3;
const preparedArt = new Map();

// Exact critically damped spring step (mass 1, damping ratio 1), using the
// actor's frame-clock delta in seconds so long frames stay stable too.
function advanceSpring(value, velocity, target, elapsed) {
    const dt = elapsed / 1000;
    const omega = Math.sqrt(scaleStiffness(SEEK_STIFFNESS));
    const displacement = value - target;
    const coefficient = velocity + omega * displacement;
    const decay = Math.exp(-omega * dt);
    value = target + (displacement + coefficient * dt) * decay;
    velocity = (velocity - omega * coefficient * dt) * decay;
    if (Math.abs(value - target) < 0.001 && Math.abs(velocity) < animationElapsed(0.001))
        return [target, 0];
    return [value, velocity];
}

async function decodeMediaImage(uri, width, height, minWidth, cancellable) {
    try {
        const file = Gio.File.new_for_uri(uri);
        if (file.is_native())
            return await decodeImage(file, width, cancellable, {mode: 'cover-crop', height, minWidth});
    } catch (error) {
        if (!cancellable.is_cancelled())
            console.debug(`andromeda: can't decode cover content: ${error.message}`);
    }
    return null;
}

function mediaImageContent(image) {
    if (!image)
        return null;
    const {bytes, width, height, stride, alpha} = image;
    const content = St.ImageContent.new_with_preferred_size(width, height);
    return content.set_bytes(global.stage.context.get_backend().get_cogl_context(), bytes,
        alpha ? Cogl.PixelFormat.RGBA_8888 : Cogl.PixelFormat.RGB_888, width, height, stride)
        ? content : null;
}

// Repeated box blurs approximate a gaussian; edges repeat their outermost pixels.
function blur(pixbuf) {
    const {width, height, rowstride} = pixbuf;
    const channels = pixbuf.n_channels;
    let pixels = Uint8Array.from(pixbuf.get_pixels());
    const pass = (lines, length, offset) => {
        const out = pixels.slice();
        for (let line = 0; line < lines; line++) {
            for (let i = 0; i < length; i++) {
                for (let c = 0; c < channels; c++) {
                    let sum = 0;
                    for (let k = -BLUR_RADIUS; k <= BLUR_RADIUS; k++)
                        sum += pixels[offset(line, Math.min(Math.max(i + k, 0), length - 1)) + c];
                    out[offset(line, i) + c] = Math.round(sum / (2 * BLUR_RADIUS + 1));
                }
            }
        }
        pixels = out;
    };
    for (let n = 0; n < BLUR_PASSES; n++) {
        pass(height, width, (y, x) => y * rowstride + x * channels);
        pass(width, height, (x, y) => y * rowstride + x * channels);
    }
    return GdkPixbuf.Pixbuf.new_from_bytes(new GLib.Bytes(pixels), pixbuf.colorspace,
        pixbuf.has_alpha, pixbuf.bits_per_sample, width, height, rowstride);
}

function artAsync(start, finish) {
    return new Promise((resolve, reject) => start((_source, result) => {
        try {
            resolve(finish(result));
        } catch (error) {
            reject(error);
        }
    }));
}

function closeArtStream(stream) {
    return artAsync(done => stream.close_async(GLib.PRIORITY_LOW, null, done),
        result => stream.close_finish(result));
}

function loadArt(source, width, height, cancellable) {
    return withImageFallback('media art decode', cancellable, async () => {
        const image = await decodeImage(source, width, cancellable, {mode: 'box', height});
        return pixbufFromImage(image);
    }, async () => {
        const pixbuf = await streamPixbufFallback(source, width, height, cancellable, GLib.PRIORITY_LOW);
        return pixbuf.apply_embedded_orientation();
    });
}

async function saveArt(pixbuf, stream, cancellable) {
    try {
        await artAsync(done => pixbuf.save_to_streamv_async(
            stream, 'png', [], [], cancellable, done),
        result => GdkPixbuf.Pixbuf.save_to_stream_finish(result));
    } finally {
        await closeArtStream(stream);
    }
}

async function removeArt(file) {
    try {
        await artAsync(done => file.delete_async(GLib.PRIORITY_LOW, null, done),
            result => file.delete_finish(result));
    } catch (error) {
        if (!error.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND))
            console.debug(`andromeda: can't remove cover art: ${error.message}`);
    }
}

async function removeArtFiles(entry) {
    const {file, sourceFile, directory} = entry;
    entry.file = entry.sourceFile = entry.directory = null;
    for (const path of [file, sourceFile, directory]) {
        if (path)
            await removeArt(path);
    }
}

// Tiny browser thumbnails become a wash of colors, larger ones a smoothly enlarged copy.
async function prepareArtImage(entry) {
    const {source, cancellable} = entry;
    let saved = false;
    try {
        const {recognized, width, height} = await withImageFallback('media art size probe', cancellable,
            () => decodeImage(source, 1, cancellable, {mode: 'info'}), () => imageInfoFallback(source, cancellable));
        if (!recognized || !width || !height)
            return null;
        if (width >= SHARP_ART_WIDTH)
            return {upscaled: source.get_uri()};
        const blurred = width < BLURRED_ART_WIDTH;
        let pixbuf = await loadArt(source, blurred ? BLUR_WIDTH : SHARP_ART_WIDTH,
            blurred ? BLUR_WIDTH : -1, cancellable);
        if (blurred) {
            const buffer = Gio.MemoryOutputStream.new_resizable();
            await saveArt(blur(pixbuf), buffer, cancellable);
            pixbuf = await loadArt(buffer.steal_as_bytes(), SHARP_ART_WIDTH, -1, cancellable);
        }
        entry.file = entry.directory.get_child('art.png');
        const output = await artAsync(done => entry.file.replace_async(null, false,
            Gio.FileCreateFlags.PRIVATE, GLib.PRIORITY_LOW, cancellable, done),
        result => entry.file.replace_finish(result));
        await saveArt(pixbuf, output, cancellable);
        saved = true;
        return {upscaled: entry.file.get_uri()};
    } catch (error) {
        if (!error.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
            console.debug(`andromeda: can't read cover art: ${error.message}`);
        return null;
    } finally {
        if (entry.file && !saved) {
            await removeArt(entry.file);
            entry.file = null;
        }
    }
}

async function prepareArtScheme(entry) {
    try {
        const {source, cancellable} = entry;
        // Run the quantizer with the decoder; an idle in the Shell can still miss frame deadlines.
        const seed = await withImageFallback('media art palette', cancellable,
            async () => (await decodeImage(source, 112, cancellable, {mode: 'seed', orient: false})).seed,
            async () => {
                const pixbuf = await samplePixbufFallback(source, 112, cancellable, GLib.PRIORITY_LOW);
                if (!pixbuf || cancellable.is_cancelled())
                    return null;
                return new Promise((resolve, reject) => {
                    entry.colorResolve = resolve;
                    entry.colorIdle = GLib.idle_add(GLib.PRIORITY_LOW, () => {
                        entry.colorIdle = 0;
                        entry.colorResolve = null;
                        try {
                            resolve(seedColors(quantizePixbuf(pixbuf))[0]);
                        } catch (error) {
                            reject(error);
                        }
                        return GLib.SOURCE_REMOVE;
                    });
                });
            });
        if (seed === null || cancellable.is_cancelled())
            return null;
        const scheme = new SchemeTonalSpot(Hct.fromInt(seed), false, 0);
        return {primary: scheme.primaryFixed, onPrimary: scheme.onPrimaryFixed, background: scheme.onSurface};
    } catch (error) {
        if (!error.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
            console.debug(`andromeda: can't sample cover art: ${error.message}`);
        return null;
    }
}

const ART_BYTE_LIMIT = 8 * 1024 * 1024;
const ART_CHUNK_SIZE = 64 * 1024;
const ART_REDIRECT_LIMIT = 5;
const ART_REDIRECT_STATUSES = [301, 302, 303, 307, 308];

async function copyArtStream(input, file, cancellable) {
    const output = await artAsync(done => file.create_async(Gio.FileCreateFlags.PRIVATE,
        GLib.PRIORITY_LOW, cancellable, done), result => file.create_finish(result));
    try {
        let remaining = ART_BYTE_LIMIT;
        while (true) {
            // One extra byte detects overflow even when the source doesn't advertise a size.
            const bytes = await artAsync(done => input.read_bytes_async(Math.min(ART_CHUNK_SIZE, remaining + 1),
                GLib.PRIORITY_LOW, cancellable, done), result => input.read_bytes_finish(result));
            const size = bytes.get_size();
            if (!size)
                return;
            if (size > remaining)
                throw new Error('Cover art is too large');
            remaining -= size;
            let chunk = bytes;
            let written = 0;
            while (written < size) {
                const count = await artAsync(done => output.write_bytes_async(chunk, GLib.PRIORITY_LOW, cancellable, done),
                    result => output.write_bytes_finish(result));
                if (!count)
                    throw new Error('Could not write cover art');
                written += count;
                if (written < size)
                    chunk = GLib.Bytes.new_from_bytes(bytes, written, size - written);
            }
        }
    } finally {
        await closeArtStream(output);
    }
}

function checkLocalArt(info) {
    if (info.get_file_type() !== Gio.FileType.REGULAR || info.get_size() > ART_BYTE_LIMIT)
        throw new Error('Invalid local cover file');
}

async function snapshotLocalArt(url, file, cancellable) {
    const [path, host] = GLib.filename_from_uri(url);
    if (host && host.toLowerCase() !== 'localhost')
        throw new Error('Cover file must be local');
    const original = Gio.File.new_for_path(path);
    const attributes = 'standard::type,standard::size';
    checkLocalArt(await artAsync(done => original.query_info_async(attributes, Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS,
        GLib.PRIORITY_LOW, cancellable, done), result => original.query_info_finish(result)));
    const input = await artAsync(done => original.read_async(GLib.PRIORITY_LOW, cancellable, done),
        result => original.read_finish(result));
    try {
        checkLocalArt(await artAsync(done => input.query_info_async(attributes, GLib.PRIORITY_LOW, cancellable, done),
            result => input.query_info_finish(result)));
        await copyArtStream(input, file, cancellable);
    } finally {
        await closeArtStream(input);
    }
}

async function snapshotRemoteArt(url, file, cancellable) {
    for (let redirects = 0; redirects <= ART_REDIRECT_LIMIT; redirects++) {
        const message = Soup.Message.new('GET', url);
        const uri = message?.get_uri();
        const scheme = uri?.get_scheme();
        if ((scheme !== 'http' && scheme !== 'https') || !uri.get_host())
            throw new Error('Cover download requires HTTP or HTTPS');
        message.add_flags(Soup.MessageFlags.NO_REDIRECT);
        const session = new Soup.Session({timeout: 15});
        let input;
        try {
            input = await artAsync(done => session.send_async(message, GLib.PRIORITY_LOW, cancellable, done),
                result => session.send_finish(result));
            const status = message.get_status();
            const headers = message.get_response_headers();
            if (status === Soup.Status.OK) {
                if (headers.get_content_length() > ART_BYTE_LIMIT)
                    throw new Error('Cover art is too large');
                await copyArtStream(input, file, cancellable);
                return;
            }
            const location = headers.get_one('Location');
            if (!ART_REDIRECT_STATUSES.includes(status) || !location)
                throw new Error('Cover download failed');
            url = GLib.Uri.resolve_relative(uri.to_string(), location, GLib.UriFlags.ENCODED);
        } finally {
            // Stop the transfer before close so an unread response body can't be drained.
            session.abort();
            if (input)
                await closeArtStream(input).catch(() => {});
        }
    }
    throw new Error('Too many cover redirects');
}

// Snapshot short-lived browser files and remote covers before handing them to the decoder.
async function snapshotArt(entry) {
    const {cancellable} = entry;
    entry.directory = Gio.File.new_for_path(GLib.dir_make_tmp('andromeda-art-XXXXXX'));
    const file = entry.sourceFile = entry.directory.get_child('cover.png');
    if (entry.url.startsWith('file://'))
        await snapshotLocalArt(entry.url, file, cancellable);
    else
        await snapshotRemoteArt(entry.url, file, cancellable);
    entry.source = file;
}

async function prepareArt(entry) {
    try {
        await snapshotArt(entry);
        const [art, roles] = await Promise.all([prepareArtImage(entry), prepareArtScheme(entry)]);
        if (art) return {...art, uri: entry.source.get_uri(), roles};
    } catch (error) {
        if (!entry.cancellable.is_cancelled())
            console.debug(`andromeda: can't cache cover art: ${error.message}`);
    }
    // A later card may retry a failed source; don't strand the previous snapshot.
    await removeArtFiles(entry);
    return null;
}

export function acquireArt(url) {
    if (!/^(file|https?):\/\//u.test(url ?? ''))
        return null;
    let entry = preparedArt.get(url);
    if (!entry) {
        entry = {url, users: 0, cancellable: new Gio.Cancellable(), art: null, file: null,
            pending: false};
        preparedArt.set(url, entry);
    }
    // A newly opened card can retry a file that wasn't readable yet.
    if (!entry.pending && !entry.art) {
        entry.pending = true;
        entry.promise = prepareArt(entry).then(art => {
            entry.pending = false;
            entry.art = art;
            return art;
        });
    }
    entry.users++;
    return entry;
}

export function releaseArt(entry) {
    if (!entry || --entry.users > 0)
        return;
    preparedArt.delete(entry.url);
    cancelImage(entry.cancellable);
    if (entry.colorIdle) {
        GLib.source_remove(entry.colorIdle);
        entry.colorIdle = 0;
        entry.colorResolve(null);
        entry.colorResolve = null;
    }
    entry.promise.then(() => removeArtFiles(entry));
}

// GNOME only knows a player's app from its DesktopEntry, which some players (e.g. Brave) omit,
// so fall back to searching installed apps for the player's Identity ("Brave Origin").
const playerApps = new WeakMap();
export function playerApp(player) {
    if (!player)
        return null;
    if (player.app)
        return player.app;
    const identity = player._mprisProxy?.Identity;
    const cached = playerApps.get(player);
    if (cached && cached.identity === identity)
        return cached.app;
    const [id] = identity ? Shell.AppSystem.search(identity).flat() : [];
    const app = id ? Shell.AppSystem.get_default().lookup_app(id) : null;
    playerApps.set(player, {identity, app});
    return app;
}

const PIP_RECHECK_US = 30 * GLib.USEC_PER_SEC;

// Whether any profile of an installed Chromium-based browser has the extension, looking
// for <config>/<browser>[/<variant>]/<profile>/Extensions/<id>.
function chromiumHasExtension(id) {
    const children = dir => {
        try {
            const files = [];
            const enumerator = dir.enumerate_children('standard::name,standard::type',
                Gio.FileQueryInfoFlags.NONE, null);
            for (let info; (info = enumerator.next_file(null));) {
                if (info.get_file_type() === Gio.FileType.DIRECTORY)
                    files.push(dir.get_child(info.get_name()));
            }
            return files;
        } catch {
            return [];
        }
    };
    const search = (dir, depth) => dir.get_child('Extensions').get_child(id).query_exists(null) ||
        (depth > 0 && children(dir).some(child => search(child, depth - 1)));
    return children(Gio.File.new_for_path(GLib.get_user_config_dir()))
        .filter(dir => CHROMIUM.test(dir.get_basename()))
        .some(dir => search(dir, 2));
}

function appIcon(player) {
    return applicationIcon(currentApp(playerApp(player))) ?? new Gio.ThemedIcon({name: 'audio-x-generic-symbolic'});
}

export function formatTime(us) {
    const total = Math.max(0, Math.floor(us / 1e6));
    const [h, m, s] = [Math.floor(total / 3600), Math.floor(total / 60) % 60, total % 60];
    const ss = String(s).padStart(2, '0');
    return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}

function pipShortcut(player) {
    const name = player?._busName ?? '';
    return PIP_SHORTCUTS.find(([pattern]) => pattern.test(name))?.[1] ?? null;
}

// One shown player's track, position and process, for its card. MPRIS only signals position
// on seeks, so the position is read on every state change and interpolated in between.
export class PlayerControl extends Signals.EventEmitter {
    constructor(player) {
        super();
        this.player = player;
        this.length = 0;
        this.pid = 0;
        this._position = 0;
        this.hasPosition = false;
        this._positionGeneration = 0;
        this._stamp = GLib.get_monotonic_time();
        this._rate = 1;
        this._trackId = null;
        this._cancellable = new Gio.Cancellable();
        this._seekedId = Gio.DBus.session.signal_subscribe(player._busName, MPRIS_PLAYER,
            'Seeked', MPRIS_PATH, null, Gio.DBusSignalFlags.NONE,
            (_conn, _sender, _path, _iface, _signal, params) => {
                this._positionGeneration++;
                [this._position] = params.recursiveUnpack();
                this.hasPosition = true;
                this._stamp = GLib.get_monotonic_time();
                this.emit('position-changed');
            });
        player.connectObject('changed', () => this._sync(), this);
        this._fetchPid();
        this._sync();
    }

    get playing() {
        return this.player.status === 'Playing';
    }

    get canSeek() {
        // GNOME's MPRIS wrapper omits CanSeek, but Gio still caches it.
        return this.player._playerProxy?.get_cached_property('CanSeek')?.unpack() ?? false;
    }

    get canPlayPause() {
        // Like CanSeek, CanPause is cached by Gio but omitted by Shell's wrapper.
        return this.playing
            ? this.player._playerProxy?.get_cached_property('CanPause')?.unpack() ?? false
            : this.player.canPlay;
    }

    get position() {
        const elapsed = this._status === 'Playing' ? (GLib.get_monotonic_time() - this._stamp) * this._rate : 0;
        const position = this._position + elapsed;
        return this.length > 0 ? Math.clamp(position, 0, this.length) : Math.max(position, 0);
    }

    get canPictureInPicture() {
        const keys = pipShortcut(this.player);
        if (keys && CHROMIUM.test(this.player._busName))
            return (this._hasPipExtension ??= chromiumHasExtension(PIP_EXTENSION));
        return !!keys;
    }

    // The extension may have been installed or removed since the last check. The scan is
    // synchronous filesystem work on the Shell thread, so popup opens reuse a recent result.
    recheckPictureInPicture() {
        const now = GLib.get_monotonic_time();
        if (!this._pipCheckedAt || now - this._pipCheckedAt > PIP_RECHECK_US) {
            this._hasPipExtension = undefined;
            this._pipCheckedAt = now;
        }
        return this.canPictureInPicture;
    }

    _fetchPid() {
        Gio.DBus.session.call('org.freedesktop.DBus', '/org/freedesktop/DBus', 'org.freedesktop.DBus',
            'GetConnectionUnixProcessID', new GLib.Variant('(s)', [this.player._busName]),
            new GLib.VariantType('(u)'), Gio.DBusCallFlags.NONE, -1, this._cancellable,
            (connection, result) => {
                try {
                    [this.pid] = connection.call_finish(result).deepUnpack();
                } catch (error) {
                    if (!error.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                        console.debug(`andromeda: no player process: ${error.message}`);
                }
            });
    }

    _sync() {
        // Carry the interpolated position over before the rate changes.
        this._position = this.position;
        this._stamp = GLib.get_monotonic_time();
        const proxy = this.player._playerProxy;
        const metadata = proxy?.Metadata ?? {};
        const length = metadata['mpris:length']?.recursiveUnpack();
        this.length = typeof length === 'number' && length > 0 ? length : 0;
        const trackId = metadata['mpris:trackid']?.recursiveUnpack() ?? null;
        const track = JSON.stringify([trackId, this.player.trackTitle, this.length]);
        const changed = track !== this._track || this._status !== this.player.status;
        if (track !== this._track) {
            this._position = 0;
            this.hasPosition = false;
        }
        this._trackId = trackId;
        this._track = track;
        this._status = this.player.status;
        this._rate = proxy?.Rate || 1;
        if (changed) this._fetchPosition();
        this.emit('changed');
    }

    _fetchPosition() {
        const generation = ++this._positionGeneration;
        Gio.DBus.session.call(this.player._busName, MPRIS_PATH, 'org.freedesktop.DBus.Properties', 'Get',
            new GLib.Variant('(ss)', [MPRIS_PLAYER, 'Position']), new GLib.VariantType('(v)'),
            Gio.DBusCallFlags.NONE, -1, this._cancellable, (connection, result) => {
                let position;
                try {
                    [position] = connection.call_finish(result).recursiveUnpack();
                } catch (error) {
                    if (!error.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                        console.debug(`andromeda: no MPRIS position: ${error.message}`);
                    return;
                }
                // A newer request, seek or Seeked signal supersedes this reply.
                if (generation !== this._positionGeneration || this._cancellable.is_cancelled() || !Number.isFinite(position))
                    return;
                this._position = position;
                this.hasPosition = true;
                this._stamp = GLib.get_monotonic_time();
                this.emit('position-changed');
            });
    }

    seek(fraction) {
        if (!this.canSeek || this.length <= 0)
            return;
        this._positionGeneration++;
        const target = Math.round(Math.clamp(fraction, 0, 1) * this.length);
        const [method, params] = this._trackId
            ? ['SetPosition', new GLib.Variant('(ox)', [this._trackId, target])]
            : ['Seek', new GLib.Variant('(x)', [target - Math.round(this.position)])];
        Gio.DBus.session.call(this.player._busName, MPRIS_PATH, MPRIS_PLAYER, method, params,
            null, Gio.DBusCallFlags.NONE, -1, this._cancellable, (connection, result) => {
                try {
                    connection.call_finish(result);
                } catch (error) {
                    if (!error.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                        console.warn(`andromeda: MPRIS ${method} failed: ${error.message}`);
                }
            });
        this._position = target;
        this._stamp = GLib.get_monotonic_time();
        this.emit('position-changed');
    }

    destroy() {
        this._positionGeneration++;
        this._cancellable.cancel();
        Gio.DBus.session.signal_unsubscribe(this._seekedId);
        this.player.disconnectObject(this);
    }
}

// Tracks the MPRIS players and gives each one that can be shown a PlayerControl. The top bar
// shows the one last started, else whichever is playing. A closed player stays hidden until
// it starts playing again.
export class MediaController extends Signals.EventEmitter {
    constructor() {
        super();
        this.player = null;
        // The players that can be shown, in the order they appeared, and their controls.
        this.players = [];
        this.controls = new Map();
        this._chosen = null;
        this._dismissed = new Set();
        this._wasPlaying = new Map();
        this._players = new Set();
        this._artEntries = new Map();
        // Focus waits and timeouts of a raise in progress; a new raise replaces them.
        this._pending = {};
        this._timeouts = new Set();
        this._pressedKeys = [];
        // Share the message list's source rather than watching the bus a second time.
        this._source = Main.panel.statusArea.dateMenu._messageList?._messageView?._mediaSource ??
            new MprisSource();
        this._source.connectObject(
            'player-added', (_source, player) => this._watch(player),
            'player-removed', (_source, player) => {
                player.disconnectObject(this);
                this._players.delete(player);
                this._dismissed.delete(player);
                this._wasPlaying.delete(player);
                releaseArt(this._artEntries.get(player));
                this._artEntries.delete(player);
                if (this._chosen === player)
                    this._chosen = null;
                this._sync();
            }, this);
        for (const player of this._source.players)
            this._watch(player);
        this._sync();
    }

    get playing() {
        return this.player?.status === 'Playing';
    }

    // Browsers often don't tell GNOME which app they are, so match the player's windows
    // by the D-Bus name owner's process too.
    _playerWindows(control) {
        const app = playerApp(control.player);
        return global.display.list_all_windows()
            .filter(window => window.get_window_type() === Meta.WindowType.NORMAL &&
                ((control.pid && window.get_pid() === control.pid) || app?.get_windows().includes(window)));
    }

    // Brings the tab or window that is playing to the front, then calls `done` once it has
    // keyboard focus. A browser window is titled after its active tab, so a window whose
    // title has the track's title is showing it. Otherwise Firefox can raise the tab over
    // MPRIS, and Chromium-based browsers, which can't, get their tab search typed into.
    // The app is only launched if it has no windows at all.
    raise(control, done = null) {
        this._cancelPending();
        const player = control.player;
        const matchingWindows = this._playerWindows(control);
        const windows = matchingWindows.filter(window => !isHiddenPlayerWindow(window))
            .sort((a, b) => b.get_user_time() - a.get_user_time());
        const title = player.trackTitle?.trim() ?? '';
        const showing = title ? windows.find(window => window.get_title()?.includes(title)) : null;
        const window = showing ?? windows[0];
        if (!window) {
            if (matchingWindows.length)
                return;
            if (player._mprisProxy?.CanRaise)
                player._mprisProxy.RaiseAsync().catch(() => {});
            else
                playerApp(player)?.activate();
            return;
        }
        if (!showing && player._mprisProxy?.CanRaise)
            player._mprisProxy.RaiseAsync().catch(() => {});
        Main.activateWindow(window);
        const searchTab = !showing && title && !player._mprisProxy?.CanRaise &&
            CHROMIUM.test(player._busName);
        if (!searchTab && !done)
            return;
        this._whenFocused(window, () => {
            if (!searchTab) {
                done();
                return;
            }
            const shortcutDuration = this._pressSpaced(TAB_SEARCH);
            this._later(shortcutDuration + TAB_SEARCH_DELAY_MS, () => {
                this._type(title.slice(0, TAB_SEARCH_CHARS));
                this._later(TAB_SEARCH_DELAY_MS, () => {
                    this._press([Clutter.KEY_Return]);
                    if (done)
                        this._later(SHORTCUT_SETTLE_MS, done, window);
                }, window);
            }, window);
        }, SHORTCUT_SETTLE_MS);
    }

    // Raise the player's tab, then press its shortcut.
    pictureInPicture(control) {
        const keys = pipShortcut(control.player);
        if (keys)
            this.raise(control, () => this._pressSpaced(keys));
    }

    _whenFocused(window, callback, delay) {
        const focused = () => {
            this._cancelPending();
            global.display.connectObject('notify::focus-window', () => {
                if (global.display.focus_window !== window)
                    this._cancelPending();
            }, this._pending);
            this._later(delay, callback, window);
        };
        if (global.display.focus_window === window) {
            focused();
            return;
        }
        global.display.connectObject('notify::focus-window', () => {
            if (global.display.focus_window === window)
                focused();
        }, this._pending);
        this._later(FOCUS_TIMEOUT_MS, () => this._cancelPending());
    }

    _later(ms, callback, window = null) {
        const id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
            this._timeouts.delete(id);
            if (window && global.display.focus_window !== window)
                this._cancelPending();
            else
                callback();
            return GLib.SOURCE_REMOVE;
        });
        this._timeouts.add(id);
    }

    _cancelPending() {
        global.display.disconnectObject(this._pending);
        for (const id of this._timeouts)
            GLib.source_remove(id);
        this._timeouts.clear();
        while (this._pressedKeys.length)
            this._keyboard.notify_keyval(GLib.get_monotonic_time(), this._pressedKeys.pop(),
                Clutter.KeyState.RELEASED);
    }

    _keyboardDevice() {
        return (this._keyboard ??= global.stage.context.get_backend().get_default_seat()
            .create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE));
    }

    // Presses the keys together, then releases them in reverse.
    _press(keys) {
        const keyboard = this._keyboardDevice();
        const time = GLib.get_monotonic_time();
        for (const key of keys)
            keyboard.notify_keyval(time, key, Clutter.KeyState.PRESSED);
        for (const key of [...keys].reverse())
            keyboard.notify_keyval(time, key, Clutter.KeyState.RELEASED);
    }

    // Space shortcut events so the client can process each modifier before the key.
    // Return the delay to the last release so follow-up input can wait for it.
    _pressSpaced(keys) {
        const keyboard = this._keyboardDevice();
        const window = global.display.focus_window;
        const events = [
            ...keys.map(key => [key, Clutter.KeyState.PRESSED]),
            ...[...keys].reverse().map(key => [key, Clutter.KeyState.RELEASED]),
        ];
        events.forEach(([key, state], i) => {
            this._later(i * SHORTCUT_KEY_DELAY_MS, () => {
                if (state === Clutter.KeyState.PRESSED)
                    this._pressedKeys.push(key);
                else
                    this._pressedKeys.pop();
                keyboard.notify_keyval(GLib.get_monotonic_time(), key, state);
            }, window);
        });
        return (events.length - 1) * SHORTCUT_KEY_DELAY_MS;
    }

    // Types letters, digits and spaces, lowercased so no Shift is needed. Punctuation is
    // skipped, which tab search's fuzzy matching tolerates.
    _type(text) {
        for (const char of text.toLowerCase()) {
            if (/[a-z0-9 ]/.test(char))
                this._press([Clutter.unicode_to_keysym(char.codePointAt(0))]);
        }
    }

    _watch(player) {
        this._players.add(player);
        this._wasPlaying.set(player, player.status === 'Playing');
        player.connectObject('changed', () => {
            const playing = player.status === 'Playing';
            if (playing && !this._wasPlaying.get(player)) {
                this._dismissed.delete(player);
                this._chosen = player;
            }
            this._wasPlaying.set(player, playing);
            this._sync();
        }, this);
        this._sync();
    }

    // Pauses the player and hides it until it plays again.
    dismiss(player) {
        if (player.status === 'Playing')
            player.playPause();
        this._dismissed.add(player);
        if (this._chosen === player)
            this._chosen = null;
        this._sync();
    }

    _sync() {
        // Players keep their prepared art across card destruction on unlock or dismissal.
        for (const player of this._players) {
            const previous = this._artEntries.get(player);
            if (previous?.url === player.trackCoverUrl)
                continue;
            const next = acquireArt(player.trackCoverUrl);
            releaseArt(previous);
            if (next)
                this._artEntries.set(player, next);
            else
                this._artEntries.delete(player);
        }
        const players = this.players = [...this._players]
            .filter(player => player.canPlay && !this._dismissed.has(player));
        for (const [player, control] of this.controls) {
            if (!players.includes(player)) {
                control.destroy();
                this.controls.delete(player);
            }
        }
        for (const player of players) {
            if (!this.controls.has(player))
                this.controls.set(player, new PlayerControl(player));
        }
        this.player = players.includes(this._chosen) ? this._chosen
            : players.find(p => p.status === 'Playing') ?? players[0] ?? null;
        this.emit('changed');
    }

    destroy() {
        this._cancelPending();
        this._keyboard?.run_dispose();
        this._keyboard = null;
        this._source.disconnectObject(this);
        for (const player of this._players)
            player.disconnectObject(this);
        for (const control of this.controls.values())
            control.destroy();
        this.controls.clear();
        for (const entry of this._artEntries.values())
            releaseArt(entry);
        this._artEntries.clear();
        this._players.clear();
        this._dismissed.clear();
        this._wasPlaying.clear();
        this._chosen = null;
        this.players = [];
        this.player = null;
    }
}

// Keep MPRIS discovery and controls alive across locks, even if one feature is toggled off.
let sharedController = null;
let controllerUsers = 0;

export function acquireMediaController() {
    sharedController ??= new MediaController();
    controllerUsers++;
    return sharedController;
}

export function releaseMediaController() {
    if (--controllerUsers === 0) {
        sharedController.destroy();
        sharedController = null;
    }
}

const MediaPillBox = GObject.registerClass(
class MediaPillBox extends St.BoxLayout {
    vfunc_allocate(box) {
        this.set_allocation(box);
        const [icon, title] = this.get_children();
        const node = this.get_theme_node();
        const content = node.get_content_box(box);
        const iconWidth = icon.get_preferred_width(content.get_height())[1];
        const spacing = node.get_length('spacing');
        const rtl = this.get_text_direction() === Clutter.TextDirection.RTL;
        const iconX = rtl ? content.x2 - iconWidth : content.x1;
        icon.allocate(new Clutter.ActorBox({x1: iconX, x2: iconX + iconWidth,
            y1: content.y1, y2: content.y2}));

        const titleWidth = Math.max(0, content.get_width() - iconWidth - spacing);
        const x = rtl ? content.x1 : content.x2 - titleWidth;
        // Use the bar's transparent inset for tall glyphs. Allocate the marquee only
        // at its final height so relayouts don't restart the hover scroll.
        const textHeight = Math.min(Math.ceil(title.get_preferred_height(-1)[1]), Main.panel.height);
        const y = Math.round((box.get_height() - textHeight) / 2);
        title.allocate(new Clutter.ActorBox({x1: x, x2: x + titleWidth, y1: y, y2: y + textHeight}));
    }
});

// Paint the tapered sine wave directly on the GPU. The stock DrawingArea remains
// responsible for input/accessibility, but animation never invalidates its surface.
let waveSnippet = null;
const WaveEffect = GObject.registerClass(
class WaveEffect extends Clutter.Effect {
    vfunc_paint_node(node) {
        const slider = this.get_actor();
        if (!this._pipeline) {
            const ctx = global.stage.context.get_backend().get_cogl_context();
            this._pipeline = Cogl.Pipeline.new(ctx);
            this._pipeline.set_layer_texture(0, Cogl.Texture2D.new_with_size(ctx, 1, 1));
            this._pipeline.set_layer_combine(0, 'RGBA = REPLACE(PREVIOUS)');
            waveSnippet ??= Cogl.Snippet.new(Cogl.SnippetHook.FRAGMENT, `
                uniform vec3 geometry;
                uniform vec4 wave;
                uniform float rtl;

                vec2 waveProfile(float x) {
                    float scale = geometry.z;
                    float wavelength = ${SEEK_WAVELENGTH}.0 * scale;
                    float fadeLength = 1.5 * wavelength;
                    float remaining = wave.x - x;
                    float envelope = clamp(remaining / fadeLength, 0.0, 1.0);
                    float envelopeSlope = remaining > 0.0 && remaining < fadeLength ? -1.0 / fadeLength : 0.0;
                    float frequency = 6.283185307179586 / wavelength;
                    float angle = frequency * (x + wave.y * scale);
                    float amplitude = wave.z * scale;
                    float sine = sin(angle);
                    return -amplitude * vec2(envelope * sine,
                        envelopeSlope * sine + envelope * frequency * cos(angle));
                }
            `, `
                vec2 p = cogl_tex_coord_in[0].st;
                float width = geometry.x, height = geometry.y;
                float scale = geometry.z;
                if (rtl > 0.5) p.x = width - p.x;
                p.y -= height * 0.5;
                float playhead = wave.x;
                vec2 profile = waveProfile(p.x);
                float e = p.y - profile.x;
                float s = profile.y;
                float x1 = p.x + e * s / (1.0 + s * s);
                float distance = length(p - vec2(x1, waveProfile(x1).x));
                float stroke = 1.0 - smoothstep(scale - 0.5, scale + 0.5, distance);
                if (p.x < 0.0 || p.x > width || abs(p.y) > ${SEEK_AMPLITUDE + 2} * scale) stroke = 0.0;
                float played = p.x <= playhead ? stroke : 0.0;
                float trackDistance = abs(p.y);
                float track = 1.0 - smoothstep(scale - 0.5, scale + 0.5, trackDistance);
                if (p.x < playhead || p.x > width) track = 0.0;
                if (wave.w < 0.5) track = stroke;
                float handle = 0.0;
                if (wave.w > 0.5) {
                    float inset = min(2.0 * scale, width * 0.5);
                    float thumb = clamp(playhead, inset, width - inset);
                    vec2 q = vec2(p.x - thumb, max(0.0, abs(p.y) - 6.0 * scale));
                    handle = 1.0 - smoothstep(2.0 * scale - 0.5, 2.0 * scale + 0.5, length(q));
                }
                cogl_color_out = cogl_color_in * max(handle, max(played, track * 0.3));
            `);
            this._pipeline.add_snippet(waveSnippet);
        }
        const pipeline = this._pipeline;
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        pipeline.set_uniform_float(pipeline.get_uniform_location('geometry'), 3, 1,
            [slider.width, slider.height, scale]);
        pipeline.set_uniform_float(pipeline.get_uniform_location('wave'), 4, 1,
            [slider.value / slider.maximum_value * slider.width, slider._phase, slider._amplitude, Number(slider._seekable)]);
        pipeline.set_uniform_1f(pipeline.get_uniform_location('rtl'),
            Number(slider.get_text_direction() === Clutter.TextDirection.RTL));
        setPaintColor(pipeline, slider.get_theme_node().get_foreground_color(), slider.get_paint_opacity());
        const paint = Clutter.PipelineNode.new(pipeline);
        node.add_child(paint);
        paint.add_texture_rectangle(new Clutter.ActorBox({x1: 0, y1: 0, x2: slider.width, y2: slider.height}),
            0, 0, slider.width, slider.height);
        slider._wavePaints = (slider._wavePaints ?? 0) + 1;
    }
});

function setPaintColor(pipeline, color, opacity) {
    const alpha = color.alpha / 255 * opacity / 255;
    const value = new Cogl.Color();
    value.init_from_4f(color.red / 255 * alpha, color.green / 255 * alpha, color.blue / 255 * alpha, alpha);
    pipeline.set_color(value);
}

// One cached circular distance field serves every ripple. Animate its transform,
// opacity and soft-ring thresholds, and clip in the card's coordinates in the
// shader. No Cairo paths or full-card raster uploads during a ripple.
let circleTexture = null;
let circleUsers = 0;
let rippleSnippet = null;
const MediaRipple = GObject.registerClass(
class MediaRipple extends St.Widget {
    constructor(card, cx, cy, color, host) {
        super({width: 128, height: 128, reactive: false});
        this._card = card;
        this._host = host;
        this.cx = cx;
        this.cy = cy;
        this.color = color;
        this.elapsed = 0;
        this.set_pivot_point(0.5, 0.5);
        this.set_position(cx - 64, cy - 64);
        circleUsers++;
        this.connect('destroy', () => {
            if (--circleUsers === 0)
                circleTexture = null;
        });
        this.advance(0);
    }

    advance(delta) {
        this.elapsed += delta;
        const t = this.elapsed / RIPPLE_MS;
        const eased = rippleSize(t);
        const {width, height} = this._card;
        this._radius = eased * Math.max(this.cx, this.cy, width - this.cx, height - this.cy);
        this._softness = (4 + 20 * (1 - eased)) * (1.25 - 0.75 * eased) *
            St.ThemeContext.get_for_stage(global.stage).scale_factor;
        this._outer = Math.max(1, 1.25 * this._radius, this._radius + this._softness);
        this.set_scale(this._outer / 64, this._outer / 64);
        this.queue_redraw();
    }

    vfunc_paint_node(node) {
        this._host._texturePaints = (this._host._texturePaints ?? 0) + 1;
        if (!circleTexture) {
            const size = 256;
            const data = new Uint8Array(size * size * 4);
            for (let y = 0; y < size; y++) {
                for (let x = 0; x < size; x++) {
                    const offset = (y * size + x) * 4;
                    const distance = Math.hypot((x + 0.5) / size - 0.5, (y + 0.5) / size - 0.5);
                    // Two channels retain 16-bit distance precision during scaling.
                    const encoded = Math.round(distance * 65535);
                    data[offset] = encoded >> 8;
                    data[offset + 1] = encoded & 255;
                    data[offset + 3] = 255;
                }
            }
            circleTexture = Cogl.Texture2D.new_from_data(global.stage.context.get_backend().get_cogl_context(),
                size, size, Cogl.PixelFormat.RGBA_8888, size * 4, data);
        }
        if (!this._pipeline) {
            this._pipeline = Cogl.Pipeline.new(global.stage.context.get_backend().get_cogl_context());
            this._pipeline.set_layer_texture(0, circleTexture);
            this._pipeline.set_layer_filters(0, Cogl.PipelineFilter.LINEAR, Cogl.PipelineFilter.LINEAR);
            this._pipeline.set_layer_wrap_mode(0, Cogl.PipelineWrapMode.CLAMP_TO_EDGE);
            if (!rippleSnippet) {
                rippleSnippet = Cogl.Snippet.new(Cogl.SnippetHook.TEXTURE_LOOKUP, `
                uniform vec4 circle;
                uniform vec4 card;
                uniform vec4 shape;
            `, null);
                rippleSnippet.set_replace(`
                vec2 uv = cogl_tex_coord.st;
                vec2 encoded = texture2D(cogl_sampler, uv).rg;
                float distance = dot(encoded, vec2(256.0, 1.0)) * (255.0 / 65535.0) * 2.0 * circle.z;
                float ring = circle.w * max(0.0, 1.0 - abs(distance - circle.x) / circle.y);
                float fill = distance <= 1.25 * circle.x ? shape.x : 0.0;
                vec2 point = (uv - 0.5) * 2.0 * circle.z + card.xy;
                vec2 q = abs(point - card.zw * 0.5) - card.zw * 0.5 + shape.y;
                float clipDistance = length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - shape.y;
                cogl_texel = vec4(max(fill, ring) * (1.0 - smoothstep(-0.5, 0.5, clipDistance)));
                `);
            }
            this._pipeline.add_layer_snippet(0, rippleSnippet);
        }
        const t = this.elapsed / RIPPLE_MS;
        const pipeline = this._pipeline;
        pipeline.set_uniform_float(pipeline.get_uniform_location('circle'), 4, 1,
            [this._radius, this._softness, this._outer, Math.clamp(Math.min(t / 0.1, 1 - (t - 0.3) / 0.7), 0, 1)]);
        pipeline.set_uniform_float(pipeline.get_uniform_location('card'), 4, 1,
            [this.cx, this.cy, this._card.width, this._card.height]);
        pipeline.set_uniform_float(pipeline.get_uniform_location('shape'), 4, 1,
            [Math.max(0, 1 - t / 0.6), this._card.get_theme_node().get_border_radius(St.Corner.TOPLEFT), 0, 0]);
        setPaintColor(pipeline, this.color, this.get_paint_opacity() * 100 / 255);
        const paint = Clutter.PipelineNode.new(pipeline);
        node.add_child(paint);
        paint.add_texture_rectangle(new Clutter.ActorBox({x1: 0, y1: 0, x2: 128, y2: 128}), 0, 0, 1, 1);
    }
});

// Keep the stock slider's input and accessibility, replacing only its painting.
const MediaSlider = GObject.registerClass(
class MediaSlider extends Slider {
    constructor(value) {
        super(value);
        this._playing = false;
        this._scrubbing = false;
        this._seekable = false;
        this._amplitude = 0;
        this._velocity = 0;
        this._phase = 0;
        this._timeline = null;
        this.add_effect_with_name('andromeda-wave', new WaveEffect());
        St.Settings.get().connectObject('notify::enable-animations', () => this._syncAnimation(),
            'notify::reduced-motion', () => this._syncAnimation(), this);
        this.connect('notify::mapped', () => this._syncAnimation());
        this.connect('destroy', () => {
            St.Settings.get().disconnectObject(this);
            this._stopAnimation();
        });
    }

    set playing(playing) {
        if (this._playing === playing)
            return;
        this._playing = playing;
        this._syncAnimation();
    }

    set scrubbing(scrubbing) {
        if (this._scrubbing === scrubbing)
            return;
        this._scrubbing = scrubbing;
        this._syncAnimation();
    }

    set seekable(seekable) {
        if (this._seekable === seekable)
            return;
        this._seekable = seekable;
        this.queue_redraw();
    }

    _moveHandle(x, _y) {
        const width = this.width;
        if (width <= 0)
            return;
        const rtl = this.get_text_direction() === Clutter.TextDirection.RTL;
        const relX = rtl ? width - x : x;
        this._unsnappedValue = Math.clamp(relX / width, 0, 1) * this.maximum_value;
        this.value = this._snapToMark(this._unsnappedValue);
    }

    get _targetAmplitude() {
        return this._playing && !this._scrubbing ? SEEK_AMPLITUDE : 0;
    }

    _syncAnimation() {
        if (!mediaAnimationsEnabled()) {
            this._stopAnimation();
            this._amplitude = 0;
            this._velocity = 0;
            this.queue_redraw();
            return;
        }
        const moving = this._amplitude !== this._targetAmplitude || this._velocity !== 0;
        if (!this.mapped || (!this._playing && !moving)) {
            this._stopAnimation();
        } else if (!this._timeline) {
            this._timeline = new Clutter.Timeline({actor: this,
                duration: SEEK_PERIOD_MS, repeat_count: -1});
            this._timeline.connectObject('new-frame', timeline => {
                this._advanceAnimation(timeline.get_delta());
            }, this);
            this._timeline.start();
        }
    }

    _advanceAnimation(elapsed) {
        const target = this._targetAmplitude;
        if (target > 0) {
            // Decreasing phase moves the wave towards the end, like drawSquiggle()'s meters.
            const step = animationElapsed(elapsed) / SEEK_PERIOD_MS * SEEK_WAVELENGTH % SEEK_WAVELENGTH;
            this._phase = (this._phase + SEEK_WAVELENGTH - step) % SEEK_WAVELENGTH;
        }

        [this._amplitude, this._velocity] = advanceSpring(
            this._amplitude, this._velocity, target, elapsed);
        this.queue_redraw();
        this._syncAnimation();
    }

    _stopAnimation() {
        if (!this._timeline)
            return;
        this._timeline.stop();
        this._timeline.disconnectObject(this);
        this._timeline.set_actor(null);
        this._timeline = null;
    }

    vfunc_repaint() {
        // Slider queues this on value/theme changes; its pixels are supplied by
        // WaveEffect. A phase update only calls queue_redraw().
        this._surfacePaints = (this._surfacePaints ?? 0) + 1;
    }
});

// These layout vfuncs only allocate children; no actor sizing, styling or effects are
// changed from allocation. The device cap follows the card, including on the lock screen.
const MediaTopRow = GObject.registerClass(
class MediaTopRow extends St.Widget {
    vfunc_get_preferred_width() {
        return [0, 400 * St.ThemeContext.get_for_stage(global.stage).scale_factor];
    }

    vfunc_get_preferred_height() {
        const height = 64 * St.ThemeContext.get_for_stage(global.stage).scale_factor;
        return [height, height];
    }

    vfunc_allocate(box) {
        this.set_allocation(box);
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const width = box.get_width();
        const [icon, device, pip, close] = this.get_children();
        const allocate = (actor, x, y, w, h) => actor.allocate(new Clutter.ActorBox({
            x1: x, y1: y, x2: x + w, y2: y + h,
        }));
        allocate(icon, 16 * scale, 16 * scale, 24 * scale, 24 * scale);
        let right = width - 16 * scale;
        for (const button of [close, pip]) {
            if (!button.visible)
                continue;
            right -= 32 * scale;
            allocate(button, right, 12 * scale, 32 * scale, 32 * scale);
            right -= 8 * scale;
        }
        const deviceWidth = Math.min(device.get_preferred_width(48 * scale)[1], width * 0.4);
        allocate(device, right - deviceWidth, 4 * scale, deviceWidth, 48 * scale);
    }
});

// A DrawingArea keeps the radial scrim cached between size/theme/color changes.
const MediaScrim = GObject.registerClass(
class MediaScrim extends St.DrawingArea {
    _init() {
        super._init({style_class: 'chromeos-media-scrim', x_expand: true, y_expand: true});
        this.add_accessible_state(Atk.StateType.HORIZONTAL);
        this.connect('repaint', () => this._paint());
        this.connect('style-changed', () => this.queue_repaint());
    }

    // In the carousel the sliver mask rounds the card, so the scrim keeps one width while
    // cards resize in a slide. DrawingArea's allocate redraws with Cairo every time it runs,
    // even for a move, so a same-size allocation only stores the box.
    set fixedWidth(width) {
        this._fixedWidth = width;
        this.queue_relayout();
    }

    vfunc_allocate(box) {
        const width = (this._fixedWidth ?? 0) * St.ThemeContext.get_for_stage(global.stage).scale_factor;
        if (width > box.get_width()) {
            const x = Math.round((box.x1 + box.x2 - width) / 2);
            box = new Clutter.ActorBox({x1: x, y1: box.y1, x2: x + width, y2: box.y2});
        }
        const size = `${box.get_width()}x${box.get_height()}`;
        if (this._fixedWidth && size === this._allocatedSize) {
            this.set_allocation(box);
            return;
        }
        this._allocatedSize = size;
        super.vfunc_allocate(box);
    }

    setColor(color, hasArt) {
        const key = `${color.join(',')}:${hasArt}`;
        if (this._key === key)
            return;
        this._key = key;
        this._color = color;
        this._hasArt = hasArt;
        this.queue_repaint();
    }

    _paint() {
        const cr = this.get_context();
        try {
            const [w, h] = this.get_surface_size();
            if (!this._color || w <= 0 || h <= 0)
                return;
            const node = this.get_theme_node();
            const radii = [St.Corner.TOPLEFT, St.Corner.TOPRIGHT, St.Corner.BOTTOMRIGHT,
                St.Corner.BOTTOMLEFT].map(corner => Math.min(node.get_border_radius(corner), w / 2, h / 2));
            const [tl, tr, br, bl] = radii;
            cr.newSubPath();
            cr.arc(w - tr, tr, tr, -Math.PI / 2, 0);
            cr.arc(w - br, h - br, br, 0, Math.PI / 2);
            cr.arc(bl, h - bl, bl, Math.PI / 2, Math.PI);
            cr.arc(tl, tl, tl, Math.PI, Math.PI * 1.5);
            cr.closePath();
            const rgb = this._color.map(channel => channel / 255);
            if (this._hasArt) {
                const gradient = new Cairo.RadialGradient(w / 2, h / 2, 0, w / 2, h / 2, Math.max(w, h) / 2);
                gradient.addColorStopRGBA(0, ...rgb, 0.65);
                gradient.addColorStopRGBA(1, ...rgb, 0.75);
                cr.setSource(gradient);
            } else {
                cr.setSourceRGB(...rgb);
            }
            cr.fill();
        } finally {
            cr.$dispose();
        }
    }
});

const colorChannels = color => [16, 8, 0].map(shift => (color >>> shift) & 255);
const colorCss = color => `rgb(${color.map(Math.round).join(',')})`;

const MediaImage = GObject.registerClass(
class MediaImage extends St.Widget {
    _init(params) {
        super._init({...params, clip_to_allocation: true});
        this._image = new Clutter.Actor({content_gravity: Clutter.ContentGravity.RESIZE_FILL, visible: false});
        this.add_child(this._image);
        this.connect('style-changed', () => this._queueClip());
        this.connect('notify::mapped', () => this._queueClip());
        this.connect('destroy', () => {
            if (this._clipIdle)
                GLib.source_remove(this._clipIdle);
        });
    }

    get imageContent() {
        return this._image.content;
    }

    setImageContent(content) {
        if (this.imageContent === content)
            return;
        this._image.content = content;
        this._image.visible = !!content;
        if (content)
            this._queueClip();
        else
            this._syncClip();
        this.queue_relayout();
    }

    _queueClip() {
        if (!this.mapped || !this.imageContent || this._clipIdle)
            return;
        this._clipIdle = GLib.idle_add(GLib.PRIORITY_HIGH_IDLE, () => {
            this._clipIdle = 0;
            this._syncClip();
            return GLib.SOURCE_REMOVE;
        });
    }

    _syncClip() {
        const node = this.imageContent && this.get_stage() ? this.get_theme_node() : null;
        const radii = node && [St.Corner.TOPLEFT, St.Corner.TOPRIGHT, St.Corner.BOTTOMRIGHT,
            St.Corner.BOTTOMLEFT].map(corner => node.get_border_radius(corner));
        if (radii?.some(radius => radius > 0)) {
            if (!this._roundedClip) {
                this._roundedClip = new RoundedBoxClip(0, {local: true});
                this.add_effect_with_name('media-image-bounds', new RevealBounds());
                this.add_effect_with_name('media-image-clip', this._roundedClip);
            }
            this._roundedClip.setCornerRadii(radii);
        } else if (this._roundedClip) {
            this.remove_effect(this._roundedClip);
            this.remove_effect_by_name('media-image-bounds');
            this._roundedClip = null;
        }
    }

    vfunc_allocate(box) {
        this.set_allocation(box);
        const width = box.get_width(), height = box.get_height();
        const content = this.imageContent;
        if (!content)
            return;
        // Keep cover cropping centered as the carousel changes the card's width.
        const imageWidth = content.preferred_width, imageHeight = content.preferred_height;
        const scale = Math.max(width / imageWidth, height / imageHeight);
        const w = Math.round(imageWidth * scale), h = Math.round(imageHeight * scale);
        const x = Math.round((width - w) / 2), y = Math.round((height - h) / 2);
        this._image.allocate(new Clutter.ActorBox({x1: x, y1: y, x2: x + w, y2: y + h}));
    }
});

// A cover-filled card per player, with its own animated album-art palette.
export class MediaCard {
    constructor(media, control, onRaise, mixer, onAudio, {locked = false, preview = false} = {}) {
        this._control = control;
        this._locked = locked;
        this._preview = preview;
        this._buttons = [];
        this._artLayers = [];
        this.actor = new St.Widget({style_class: 'chromeos-media-card',
            layout_manager: new Clutter.BinLayout(), x_expand: true, reactive: locked});
        this.actor.add_accessible_state(Atk.StateType.HORIZONTAL);
        if (locked)
            this.actor.add_style_class_name('chromeos-media-locked');
        this._art = new St.Widget({layout_manager: new Clutter.BinLayout(), x_expand: true, y_expand: true});
        this._art.add_accessible_state(Atk.StateType.HORIZONTAL);
        this._scrim = new MediaScrim();
        if (preview)
            this._scrim.fixedWidth = MEDIA_CARD_WIDTH;
        this.actor.add_child(this._art);
        this.actor.add_child(this._scrim);
        // Non-reactive content lets background clicks reach the player button underneath.
        const open = this._open = new St.Button({style_class: 'chromeos-media-open', can_focus: !locked && !preview,
            reactive: !locked && !preview,
            accessible_name: 'Open player', x_expand: true, y_expand: true});
        if (!locked) {
            open.connect('clicked', () => {
                if (this._preview)
                    return;
                onRaise?.();
                media.raise(control);
            });
        }
        open.add_accessible_state(Atk.StateType.HORIZONTAL);
        this.actor.add_child(open);

        const content = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL,
            style_class: 'chromeos-media-content', x_expand: true, y_expand: true});
        content.add_accessible_state(Atk.StateType.HORIZONTAL);
        this.actor.add_child(content);
        const top = new MediaTopRow({x_expand: true});
        this._appIcon = new St.Icon({icon_size: 24, y_align: Clutter.ActorAlign.CENTER});
        top.add_accessible_state(Atk.StateType.HORIZONTAL);
        top.add_child(this._appIcon);
        const deviceBox = this._deviceSurface = new St.BoxLayout({style_class: 'chromeos-media-device-content',
            y_align: Clutter.ActorAlign.CENTER});
        deviceBox.add_accessible_state(Atk.StateType.HORIZONTAL);
        deviceBox.add_child(new St.Icon({icon_name: 'audio-speakers-symbolic', icon_size: 16,
            y_align: Clutter.ActorAlign.CENTER}));
        this._deviceName = new St.Label({y_align: Clutter.ActorAlign.CENTER, min_width: 0});
        this._deviceName.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        this._deviceName.clutter_text.single_line_mode = true;
        deviceBox.add_child(this._deviceName);
        this._device = new St.Button({style_class: 'chromeos-media-device',
            can_focus: !locked && !preview, reactive: !locked && !preview,
            y_align: Clutter.ActorAlign.CENTER, child: deviceBox});
        this._device.add_accessible_state(Atk.StateType.HORIZONTAL);
        if (!locked) {
            this._device.connect('clicked', () => {
                if (!this._preview)
                    onAudio();
            });
        }
        top.add_child(this._device);
        const syncDevice = () => {
            const sink = mixer.get_default_sink();
            this._deviceName.text = sink ? audioDeviceName(sink.get_description() ?? '',
                sink.get_name(), streamPort(sink)) : '';
            this._deviceName.visible = !!this._deviceName.text;
            this._device.accessible_name = `Audio output: ${this._deviceName.text}`;
            this._applyColors();
        };
        mixer.connectObject('default-sink-changed', syncDevice,
            'active-output-update', syncDevice, 'state-changed', syncDevice, this.actor);
        syncDevice();
        this._pip = this._button(null, 'Picture in picture', () => {
            onRaise?.();
            media.pictureInPicture(control);
        });
        this._pip.child.gicon = new Gio.FileIcon({file: PIP_ICON});
        this._close = this._button('window-close-symbolic', 'Close', () => media.dismiss(control.player));
        for (const button of [this._pip, this._close]) {
            button.visible = !locked;
            button.add_style_class_name('chromeos-media-corner');
            top.add_child(button);
        }
        content.add_child(top);

        const middle = new St.BoxLayout({style_class: 'chromeos-media-middle', x_expand: true,
            y_expand: false});
        middle.add_accessible_state(Atk.StateType.HORIZONTAL);
        this._thumb = new MediaImage({style_class: 'chromeos-media-thumb',
            y_align: Clutter.ActorAlign.CENTER});
        this._thumb.add_accessible_state(Atk.StateType.HORIZONTAL);
        middle.add_child(this._thumb);
        const info = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL,
            style_class: 'chromeos-media-info', x_expand: true, y_align: Clutter.ActorAlign.CENTER});
        info.add_accessible_state(Atk.StateType.HORIZONTAL);
        this._title = new St.Label({style_class: 'chromeos-media-title'});
        this._artist = new St.Label({style_class: 'chromeos-media-artist'});
        for (const label of [this._title, this._artist]) {
            label.clutter_text.ellipsize = Pango.EllipsizeMode.END;
            label.clutter_text.single_line_mode = true;
            // Clutter requires both overrides when natural width is below the text minimum.
            label.set({min_width: 0, natural_width: 0});
            info.add_child(label);
        }
        middle.add_child(info);
        this._playPause = this._button('', 'Play or pause', () => {
            if (!this._playPause.reactive)
                return;
            control.player.playPause();
            this._bumpPlayButton();
            this._startRipple();
        });
        this._playPause.add_style_class_name('chromeos-media-play');
        this._playPause.connectObject('notify::hover', () => this._applyColors(),
            'notify::pressed', () => this._applyColors(),
            'key-focus-in', () => this._applyColors(), 'key-focus-out', () => this._applyColors(), this.actor);
        this._playPause.child.icon_size = 24;
        this._playPause.set_pivot_point(0.5, 0.5);
        this._playPause.connectObject('notify::mapped', () => {
            if (!this._playPause.mapped) {
                this._stopTimeline('_bumpTimeline');
                this._playPause.set_scale(1, 1);
            }
        }, this.actor);
        middle.add_child(this._playPause);
        content.add_child(middle);

        this._progressRow = new St.BoxLayout({style_class: 'chromeos-media-progress-row'});
        this._progressRow.add_accessible_state(Atk.StateType.HORIZONTAL);
        this._previous = this._button('media-skip-backward-symbolic', 'Previous',
            () => control.player.previous());
        this._next = this._button('media-skip-forward-symbolic', 'Next', () => control.player.next());
        for (const button of [this._previous, this._next]) {
            button.add_style_class_name('chromeos-media-skip');
            button.child.icon_size = 22;
        }
        this._elapsed = new St.Label({style_class: 'chromeos-media-time', y_align: Clutter.ActorAlign.CENTER});
        this._slider = new MediaSlider(0);
        this._slider.add_style_class_name('chromeos-media-progress');
        this._slider.set({x_expand: true, y_align: Clutter.ActorAlign.CENTER, accessible_name: 'Position'});
        this._total = new St.Label({style_class: 'chromeos-media-time', y_align: Clutter.ActorAlign.CENTER});
        for (const label of [this._elapsed, this._total]) {
            label.clutter_text.single_line_mode = true;
            label.clutter_text.set_line_alignment(Pango.Alignment.CENTER);
        }
        this._previousSlot = new St.Widget({layout_manager: new Clutter.BinLayout()});
        this._nextSlot = new St.Widget({layout_manager: new Clutter.BinLayout()});
        for (const slot of [this._previousSlot, this._nextSlot])
            slot.add_accessible_state(Atk.StateType.HORIZONTAL);
        this._previousSlot.add_child(this._previous);
        this._previousSlot.add_child(this._elapsed);
        this._nextSlot.add_child(this._next);
        this._nextSlot.add_child(this._total);
        for (const actor of [this._previousSlot, this._slider, this._nextSlot])
            this._progressRow.add_child(actor);
        content.add_child(this._progressRow);

        this._ripples = [];
        this._ripple = new St.Widget({style_class: 'chromeos-media-ripple',
            reactive: false, x_expand: true, y_expand: true});
        // Ripples are placed at the play button and scaled past the card. Without a size of its
        // own, the layer keeps them out of the card's preferred size, which sets the lock-screen
        // column's width.
        this._ripple.set({min_width: 0, natural_width: 0, min_height: 0, natural_height: 0});
        this._ripple.add_accessible_state(Atk.StateType.HORIZONTAL);
        this.actor.add_child(this._ripple);
        this._ripple.connectObject('notify::mapped', () => {
            if (!this._ripple.mapped)
                this._clearRipples();
        }, this.actor);

        // Drags seek once on release; clicks, scrolls and keys seek as the value changes.
        this._dragging = false;
        this._slider.connect('drag-begin', () => {
            this._dragging = true;
            this._slider.scrubbing = true;
            this._syncNavigation();
        });
        this._slider.connect('drag-end', () => {
            this._dragging = false;
            this._slider.scrubbing = false;
            this._syncNavigation();
            control.seek(this._slider.value);
        });
        this._slider.connect('notify::value', () => {
            if (this._updating)
                return;
            if (this._dragging)
                this._elapsed.text = formatTime(this._slider.value * control.length);
            else
                control.seek(this._slider.value);
        });

        control.connectObject(
            'changed', () => this._sync(),
            'position-changed', () => this._updatePosition(), this);
        if (!this._preview) {
            Shell.AppSystem.get_default().connectObject('installed-changed',
                () => { this._appIcon.gicon = appIcon(control.player); }, this.actor);
        }
        this.actor.connect('notify::mapped', () => {
            if (this.actor.mapped && !this._preview)
                this._pip.visible = !this._locked && control.recheckPictureInPicture();
            this._syncTicking();
            // Defer styling/effect changes out of the map/unmap signal.
            this._queueColors();
            if (this.actor.mapped)
                this._queueArtDecode();
            else
                this._cancelArtDecode();
        });
        this._themeContext = St.ThemeContext.get_for_stage(global.stage);
        this._themeContext.connectObject('notify::scale-factor', () => this._queueArtDecode(), this.actor);
        Main.layoutManager.connectObject('monitors-changed', () => this._queueArtDecode(), this.actor);
        this.actor.connect('stage-views-changed', () => this._queueArtDecode());
        if (locked)
            this._art.connect('notify::allocation', () => this._queueArtDecode());
        this.actor.connect('destroy', () => this._destroy());
        St.Settings.get().connectObject('notify::enable-animations', () => this._syncAnimations(),
            'notify::reduced-motion', () => this._syncAnimations(), this.actor);
        this.actor.connect('style-changed', () => this._queueColors());
        let fitIdle = 0;
        const fitArtist = () => {
            if (this._destroyed || fitIdle || !this.actor.mapped)
                return;
            const theme = St.ThemeContext.get_for_stage(global.stage);
            if (this._artist.visible && theme.get_resolution() <= 96 * theme.scale_factor)
                return;
            fitIdle = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                fitIdle = 0;
                if (this.actor.mapped) {
                    const scale = theme.scale_factor;
                    const captions = this._title.get_preferred_height(-1)[1] + this._artist.get_preferred_height(-1)[1];
                    // The fixed card reserves 64dp for the top and 48dp for playback.
                    this._artist.visible = Math.ceil(captions) <= (MEDIA_CARD_HEIGHT - 64 - 48) * scale;
                }
                return GLib.SOURCE_REMOVE;
            });
        };
        this._title.connect('style-changed', fitArtist);
        this._artist.connect('style-changed', fitArtist);
        this.actor.connect('notify::mapped', fitArtist);
        this.actor.connect('destroy', () => {
            if (fitIdle)
                GLib.source_remove(fitIdle);
        });
        this._sync();
        this._queueColors();
        // Preview controls and timestamp labels can all be hidden and non-reactive.
        stableTree(this.actor);
    }

    _button(iconName, accessibleName, callback) {
        const button = new St.Button({style_class: 'chromeos-media-button', can_focus: !this._preview,
            reactive: !this._preview,
            accessible_name: accessibleName, y_align: Clutter.ActorAlign.CENTER,
            child: new St.Icon({icon_name: iconName, icon_size: 16})});
        // St ignores CSS opacity. Preview cards turn every button off but show them at full strength.
        button.connect('notify::reactive', () => this._dimButton(button));
        this._buttons.push(button);
        this._dimButton(button);
        button.connect('clicked', () => {
            if (!this._preview)
                callback();
        });
        return button;
    }

    _dimButton(button) {
        button.opacity = button.reactive || this._preview ? 255 : 102;
    }

    setPreview(preview) {
        if (this._preview === preview)
            return;
        this._preview = preview;
        if (!preview && !this._locked && this.actor.mapped)
            this._pip.visible = this._control.recheckPictureInPicture();
        this._syncInteractivity();
        // A button that stays off, such as Previous at the first track, gets no notify::reactive.
        for (const button of this._buttons)
            this._dimButton(button);
    }

    _syncInteractivity() {
        const {player, canSeek, canPlayPause} = this._control;
        for (const button of [this._open, this._device, this._pip, this._close]) {
            button.reactive = !this._locked && !this._preview;
            button.can_focus = button.reactive && button.visible;
        }
        this._playPause.reactive = !this._preview && canPlayPause;
        this._playPause.can_focus = this._playPause.reactive;
        this._slider.reactive = canSeek && !this._preview;
        this._slider.can_focus = this._slider.reactive;
        this._previous.reactive = player.canGoPrevious && !this._preview;
        this._next.reactive = player.canGoNext && !this._preview;
        this._syncNavigation();
    }

    _sync() {
        const {player, length, canSeek} = this._control;
        this._syncArt(player.trackCoverUrl);
        this._appIcon.gicon = appIcon(player);
        this._title.text = player.trackTitle;
        this._artist.text = player.trackArtists.join(', ');
        const rtl = this.actor.get_text_direction() === Clutter.TextDirection.RTL;
        syncTextAlignment(this._title, rtl);
        syncTextAlignment(this._artist, rtl);
        this._playPause.child.icon_name = this._control.playing
            ? 'media-playback-pause-symbolic' : 'media-playback-start-symbolic';
        this._syncPlayRadius();
        this._slider.playing = this._control.playing;
        this._slider.seekable = canSeek;
        this._pip.visible = !this._locked && this._control.canPictureInPicture;
        this._total.text = formatTime(length);
        this._syncInteractivity();
        this._updatePosition();
        this._syncTicking();
    }

    _syncAnimations() {
        if (mediaAnimationsEnabled())
            return;
        this._stopTimeline('_bumpTimeline');
        this._stopTimeline('_rippleTimeline');
        this._playPause.set_scale(1, 1);
        this._clearRipples();
        this._finishArtFade();
        this._syncColors();
    }

    _syncPlayRadius() {
        this._targetRadius = this._control.playing ? 16 : 24;
        this._syncColors();
    }

    _syncNavigation() {
        const {player} = this._control;
        this._elapsed.visible = this._total.visible = this._dragging;
        for (const [button, slot, available] of [
            [this._previous, this._previousSlot, player.canGoPrevious],
            [this._next, this._nextSlot, player.canGoNext],
        ]) {
            button.visible = !this._dragging && available;
            button.can_focus = button.visible && !this._preview;
            slot.style = !this._dragging && !available ? 'width: 16px;' : null;
        }
    }

    _queueColors() {
        if (this._colorIdle || this._destroyed)
            return;
        this._colorIdle = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._colorIdle = 0;
            this._syncColors();
            return GLib.SOURCE_REMOVE;
        });
    }

    _syncColors() {
        // Cards are constructed before their owner parents them. Theme lookups on an
        // unparented St widget warn and cannot supply the shell's palette yet.
        if (!this.actor.get_stage())
            return;
        const node = this.actor.get_theme_node();
        const fallback = {};
        for (const role of ['primary', 'onPrimary', 'background']) {
            const [, color] = node.lookup_color(`-media-${role}`, false);
            fallback[role] = [color.red, color.green, color.blue];
        }
        const roles = this._displayedArt?.roles;
        this._targetColors = roles ? Object.fromEntries(Object.entries(roles)
            .map(([role, color]) => [role, colorChannels(color)])) : fallback;
        this._targetRadius = this._control.playing ? 16 : 24;
        if (!this._colors || !this.actor.mapped || !mediaAnimationsEnabled()) {
            this._stopTimeline('_schemeTimeline');
            this._colors = Object.fromEntries(Object.entries(this._targetColors)
                .map(([role, channels]) => [role, [...channels]]));
            this._colorVelocity = {primary: [0, 0, 0], onPrimary: [0, 0, 0], background: [0, 0, 0]};
            this._playRadius = this._targetRadius;
            this._radiusVelocity = 0;
            if (!this.actor.mapped && this._artTimeline)
                this._finishArtFade();
            this._applyColors();
            return;
        }
        const settled = this._playRadius === this._targetRadius &&
            Object.keys(this._colors).every(role => this._colors[role]
                .every((channel, i) => channel === this._targetColors[role][i]));
        if (settled) {
            this._applyColors();
            return;
        }
        if (this._schemeTimeline)
            return;
        this._schemeTimeline = new Clutter.Timeline({actor: this.actor, duration: 1000, repeat_count: -1});
        this._schemeTimeline.connectObject('new-frame', timeline => {
            const elapsed = timeline.get_delta();
            let moving = false;
            for (const role of Object.keys(this._colors)) {
                for (let i = 0; i < 3; i++) {
                    [this._colors[role][i], this._colorVelocity[role][i]] = advanceSpring(
                        this._colors[role][i], this._colorVelocity[role][i], this._targetColors[role][i], elapsed);
                    moving ||= this._colors[role][i] !== this._targetColors[role][i];
                }
            }
            [this._playRadius, this._radiusVelocity] = advanceSpring(
                this._playRadius, this._radiusVelocity, this._targetRadius, elapsed);
            moving ||= this._playRadius !== this._targetRadius;
            this._applyColors();
            if (!moving)
                this._stopTimeline('_schemeTimeline');
        }, this.actor);
        this._schemeTimeline.start();
    }

    _applyColors() {
        if (!this._colors)
            return;
        const {primary, onPrimary, background} = this._colors;
        const state = this._playPause.pressed ? 0.1
            : this._playPause.hover || this._playPause.has_key_focus() ? 0.08 : 0;
        const fill = primary.map((channel, i) => channel + (onPrimary[i] - channel) * state);
        this._playPause.style = `color: ${colorCss(onPrimary)}; background-color: ${colorCss(fill)}; ` +
            `border-radius: ${this._playRadius}px;`;
        const named = !!this._deviceName.text;
        this._deviceSurface.style = `color: ${colorCss(named ? onPrimary : primary)}; ` +
            `background-color: ${named ? colorCss(primary) : 'transparent'}; ` +
            `border: ${named ? 0 : 1}px solid ${colorCss(primary)}; ` +
            `padding: ${named ? '4px 8px' : '3px 7px'};`;
        this._ripple.style = `color: ${colorCss(primary)};`;
        const color = new Cogl.Color();
        color.init_from_4f(...primary.map(channel => channel / 255), 1);
        for (const ripple of this._ripples)
            ripple.color = color;
        this._scrim.setColor(background, this._artLayers.length > 0);
    }

    _bumpPlayButton(growing = true) {
        this._stopTimeline('_bumpTimeline');
        if (!this._playPause.mapped || !mediaAnimationsEnabled()) {
            this._playPause.set_scale(1, 1);
            return;
        }
        const from = this._playPause.scale_x;
        const target = growing ? 1.125 : 1;
        this._bumpTimeline = new Clutter.Timeline({actor: this._playPause,
            duration: adjustAnimationTime(motionTime(PLAY_BUMP_MS)), progress_mode: Clutter.AnimationMode.CUBIC_BEZIER});
        setTimelineBezier(this._bumpTimeline, 0.4, 0, 0.2, 1);
        this._bumpTimeline.connectObject('new-frame', timeline => {
            const scale = from + (target - from) * timeline.get_progress();
            this._playPause.set_scale(scale, scale);
        }, 'completed', () => {
            this._stopTimeline('_bumpTimeline');
            this._playPause.set_scale(target, target);
            if (growing)
                this._bumpPlayButton(false);
        }, this.actor);
        this._bumpTimeline.start();
    }

    _startRipple() {
        if (!this._ripple.mapped || !mediaAnimationsEnabled())
            return;
        const [x, y] = this._playPause.get_transformed_position();
        const [width, height] = this._playPause.get_transformed_size();
        const [ok, cx, cy] = this.actor.transform_stage_point(x + width / 2, y + height / 2);
        if (!ok)
            return;
        const ripple = new MediaRipple(this.actor, cx, cy,
            this._ripple.get_theme_node().get_foreground_color(), this._ripple);
        this._ripple.add_child(ripple);
        this._ripples.push(ripple);
        if (this._rippleTimeline)
            return;
        this._rippleTimeline = new Clutter.Timeline({actor: this._ripple,
            duration: RIPPLE_MS, repeat_count: -1, progress_mode: Clutter.AnimationMode.LINEAR});
        this._rippleTimeline.connectObject('new-frame', timeline => {
            for (const ripple of this._ripples) {
                ripple.advance(animationElapsed(timeline.get_delta()));
                if (ripple.elapsed >= RIPPLE_MS)
                    ripple.destroy();
            }
            this._ripples = this._ripples.filter(ripple => ripple.elapsed < RIPPLE_MS);
            if (!this._ripples.length)
                this._stopTimeline('_rippleTimeline');
        }, this.actor);
        this._rippleTimeline.start();
    }

    _clearRipples() {
        this._stopTimeline('_rippleTimeline');
        for (const ripple of this._ripples)
            ripple.destroy();
        this._ripples = [];
    }

    _stopTimeline(name) {
        const timeline = this[name];
        if (!timeline)
            return;
        timeline.stop();
        timeline.disconnectObject(this.actor);
        timeline.set_actor(null);
        this[name] = null;
    }

    // Both cards use the retained local copy, including remote and browser art.
    _syncArt(url) {
        if (url === this._artUrl && this._artRequest)
            return;
        this._cancelArtDecode();
        this._artUrl = url;
        if (!this._artLayers.some(layer => layer.request === this._artRequest))
            releaseArt(this._artEntry);
        const entry = this._artEntry = acquireArt(url);
        const request = this._artRequest = {entry, decoded: {cover: null, thumb: null}, failures: 0};
        if (!entry || entry.art)
            this._setArt(entry?.art ?? null);
        entry?.promise.then(art => {
            if (!this._destroyed && this._artRequest === request)
                this._setArt(art);
        });
    }

    _setArt(art) {
        if (this._artRequest.art === art)
            return;
        this._artRequest.art = art;
        this._cancelArtDecode();
        if (art)
            this._queueArtDecode();
        else
            this._showArt(null, null, null);
    }

    _cancelArtDecode() {
        this._disconnectArtUpdate();
        cancelImage(this._artDecode?.cancellable);
        this._artDecode = null;
    }

    _disconnectArtUpdate() {
        if (this._artUpdateId)
            global.stage.disconnect(this._artUpdateId);
        this._artUpdateId = 0;
    }

    _queueArtDecode() {
        if (!this.actor.mapped || !this._artRequest?.art || this._artUpdateId)
            return;
        // Layout can reuse the previous box without emitting notify::allocation.
        this._artUpdateId = global.stage.connect('after-update', () => this._decodeArt());
        global.stage.schedule_update();
    }

    async _decodeArt() {
        if (!this._art.has_allocation())
            return;
        const {x1, y1, x2, y2} = this._art.allocation;
        if (x2 <= x1 || y2 <= y1)
            return;
        this._disconnectArtUpdate();
        const request = this._artRequest;
        const {art} = request;
        const themeScale = this._themeContext.scale_factor;
        const views = this.actor.peek_stage_views();
        const viewScale = views.length ? Math.max(...views.map(view => view.get_scale())) : this.actor.get_resource_scale();
        // The allocation and theme lengths already include St's integer scale.
        const pixelScale = Math.max(themeScale, viewScale) / themeScale;
        const height = this._locked ? Math.ceil((y2 - y1) * pixelScale)
            : Math.ceil(MEDIA_CARD_HEIGHT * themeScale * pixelScale);
        const width = this._locked ? Math.ceil((x2 - x1) * pixelScale)
            : Math.ceil(height * MEDIA_CARD_WIDTH / MEDIA_CARD_HEIGHT);
        const minWidth = this._locked ? width : Math.floor(height * MEDIA_CARD_MIN_WIDTH / MEDIA_CARD_HEIGHT);
        const thumbNode = this._thumb.get_theme_node();
        const thumbWidth = Math.ceil(thumbNode.get_width() * pixelScale);
        const thumbHeight = Math.ceil(thumbNode.get_height() * pixelScale);
        const size = `${width}x${height}/${thumbWidth}x${thumbHeight}`;
        if (this._artDecode?.size === size)
            return;
        this._cancelArtDecode();
        if (request.decodeSize !== size) {
            request.decodeSize = size;
            request.failures = 0;
        }
        const needCover = request.decoded.cover !== size;
        const needThumb = request.decoded.thumb !== size;
        if ((!needCover && !needThumb) || request.failures >= 3)
            return;
        const cancellable = new Gio.Cancellable();
        const decode = this._artDecode = {size, cancellable};
        const [image, thumb] = await Promise.all([
            needCover ? decodeMediaImage(art.upscaled ?? art.uri, width, height, minWidth, cancellable) : null,
            needThumb ? decodeMediaImage(art.uri ?? art.upscaled, thumbWidth, thumbHeight, thumbWidth, cancellable) : null,
        ]);
        if (this._artDecode !== decode)
            return;
        this._artDecode = null;
        if (cancellable.is_cancelled())
            return;
        const imageContent = mediaImageContent(image);
        const thumbContent = mediaImageContent(thumb);
        if (imageContent)
            request.decoded.cover = size;
        if (thumbContent)
            request.decoded.thumb = size;
        if ((needCover && !imageContent) || (needThumb && !thumbContent))
            request.failures++;
        this._showArt(art, imageContent, thumbContent, this._displayedArt === art);
    }

    _showArt(art, imageContent, thumbContent, refresh = false) {
        if (refresh)
            thumbContent ??= this._thumb.imageContent;
        this._thumb.setImageContent(thumbContent);
        this._thumb.visible = !!thumbContent;
        // A scale refresh updates the same layer and keeps its art reference and fade.
        if (refresh && (this._activeArtLayer || !imageContent)) {
            if (imageContent)
                this._activeArtLayer.actor.setImageContent(imageContent);
            return;
        }
        this._displayedArt = imageContent || thumbContent ? art : null;
        this._stopTimeline('_artTimeline');
        this._activeArtLayer = null;
        if (imageContent) {
            const actor = new MediaImage({style_class: 'chromeos-media-art', x_expand: true, y_expand: true,
                opacity: 0});
            actor.add_accessible_state(Atk.StateType.HORIZONTAL);
            this._art.add_child(actor);
            actor.setImageContent(imageContent);
            this._activeArtLayer = {actor, entry: this._artEntry, request: this._artRequest};
            this._artLayers.push(this._activeArtLayer);
        }
        this.actor[this._displayedArt ? 'add_style_class_name' : 'remove_style_class_name']('has-art');
        this._syncColors();
        if (!this._artLayers.length || !this.actor.mapped || !mediaAnimationsEnabled()) {
            this._finishArtFade();
            return;
        }
        const layers = this._artLayers.map(layer => ({...layer, from: layer.actor.opacity,
            // Keep the outgoing composite behind the incoming cover, avoiding a dark
            // dip halfway through a crossfade between opaque images.
            target: imageContent ? (layer === this._activeArtLayer ? 255 : layer.actor.opacity) : 0}));
        this._artTimeline = new Clutter.Timeline({actor: this.actor, duration: adjustAnimationTime(300),
            progress_mode: Clutter.AnimationMode.LINEAR});
        this._artTimeline.connectObject('new-frame', timeline => {
            const progress = timeline.get_progress();
            for (const layer of layers)
                layer.actor.opacity = layer.from + (layer.target - layer.from) * progress;
        }, 'completed', () => this._finishArtFade(), this.actor);
        this._artTimeline.start();
    }

    _finishArtFade() {
        this._stopTimeline('_artTimeline');
        this._artLayers = this._artLayers.filter(layer => {
            if (layer === this._activeArtLayer) {
                layer.actor.opacity = 255;
                return true;
            }
            layer.actor.destroy();
            if (layer.request !== this._artRequest)
                releaseArt(layer.entry);
            return false;
        });
        this._applyColors();
    }

    _updatePosition() {
        const {length} = this._control;
        if (this._dragging || length <= 0)
            return;
        const position = this._control.position;
        this._updating = true;
        this._slider.value = position / length;
        // Stock key/scroll steps start from _unsnappedValue when set: a stale one from an
        // earlier seek would jump playback back there instead of stepping from here.
        this._slider._unsnappedValue = null;
        this._updating = false;
        this._elapsed.text = formatTime(position);
    }

    _syncTicking() {
        const tick = this.actor.mapped && this._control.playing && this._control.length > 0;
        if (tick && !this._tickId) {
            this._tickId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, TICK_MS, () => {
                this._updatePosition();
                return GLib.SOURCE_CONTINUE;
            });
        } else if (!tick && this._tickId) {
            GLib.source_remove(this._tickId);
            this._tickId = 0;
        }
        if (tick)
            this._updatePosition();
    }

    _destroy() {
        this._destroyed = true;
        this._cancelArtDecode();
        this._themeContext.disconnectObject(this.actor);
        Main.layoutManager.disconnectObject(this.actor);
        St.Settings.get().disconnectObject(this.actor);
        for (const name of ['_bumpTimeline', '_rippleTimeline', '_schemeTimeline', '_artTimeline'])
            this._stopTimeline(name);
        this._ripples = [];
        if (this._tickId)
            GLib.source_remove(this._tickId);
        this._tickId = 0;
        if (this._colorIdle)
            GLib.source_remove(this._colorIdle);
        this._colorIdle = 0;
        for (const layer of this._artLayers) {
            if (layer.request !== this._artRequest)
                releaseArt(layer.entry);
        }
        this._artLayers = [];
        this._activeArtLayer = null;
        releaseArt(this._artEntry);
        this._artEntry = null;
        this._control.disconnectObject(this);
    }
}


// Every carousel item uses the same mask, expanding from a middle-cropped sliver to hero.
// Material 3's smallest carousel item: heroes are 352 at the ends and 304 between.
const ITEM_TRAVEL = 200;

function interpolateKeylines(from, to, progress) {
    return to.map((state, i) => ({
        x: from[i].x + (state.x - from[i].x) * progress,
        width: from[i].width + (state.width - from[i].width) * progress,
        contentWidth: from[i].contentWidth + (state.contentWidth - from[i].contentWidth) * progress,
    }));
}

function rubberBandPosition(position, count) {
    const end = Math.clamp(position, 0, count - 1);
    return end + Math.clamp((position - end) * 0.3, -0.12, 0.12);
}

function scrollVelocity(samples) {
    const first = samples[0], last = samples.at(-1);
    const elapsed = last.time - first.time;
    return elapsed > 0 ? (last.position - first.position) / elapsed : 0;
}

function projectPosition(position, velocity, startIndex, count) {
    return Math.clamp(Math.round(position + velocity * 150),
        Math.max(0, startIndex - 1), Math.min(count - 1, startIndex + 1));
}

const MediaSliver = GObject.registerClass(
class MediaSliver extends St.Widget {
    _init(card, onSelect) {
        super._init({style_class: 'chromeos-media-sliver', clip_to_allocation: true});
        this.add_accessible_state(Atk.StateType.HORIZONTAL);
        this._card = card;
        this._contentWidth = MEDIA_CARD_WIDTH;
        this.add_child(card.actor);
        const open = this._open = new St.Button({can_focus: true});
        open.add_accessible_state(Atk.StateType.HORIZONTAL);
        open.connect('clicked', onSelect);
        this.add_child(open);
        const syncName = () => { open.accessible_name = `Show ${card._control.player.trackTitle}`; };
        card._control.connectObject('changed', syncName, this);
        this.connect('destroy', () => card._control.disconnectObject(this));
        syncName();
        this.add_effect(new RevealBounds());
        this.clipEffect = new RoundedBoxClip(28 * St.ThemeContext.get_for_stage(global.stage).scale_factor,
            {local: true});
        this.add_effect(this.clipEffect);
    }

    setSelected(selected) {
        const focused = selected && this._open.has_key_focus();
        this._card.setPreview(!selected);
        this._open.visible = this._open.reactive = this._open.can_focus = !selected;
        if (focused)
            this._card._open.grab_key_focus();
    }

    setContentWidth(width) {
        if (this._contentWidth === width)
            return;
        this._contentWidth = width;
        // The mask can keep its box when the content shrinks at the end of a slide.
        this.queue_relayout();
    }

    vfunc_get_preferred_width() {
        const width = SLIVER_WIDTH * St.ThemeContext.get_for_stage(global.stage).scale_factor;
        return [width, width];
    }

    vfunc_get_preferred_height() {
        const height = MEDIA_CARD_HEIGHT * St.ThemeContext.get_for_stage(global.stage).scale_factor;
        return [height, height];
    }

    vfunc_allocate(box) {
        this.set_allocation(box);
        const width = box.get_width(), height = box.get_height();
        const hero = Math.round(this._contentWidth * St.ThemeContext.get_for_stage(global.stage).scale_factor);
        const [card, open] = this.get_children();
        card.allocate(new Clutter.ActorBox({x1: (width - hero) / 2, y1: 0,
            x2: (width + hero) / 2, y2: height}));
        open.allocate(new Clutter.ActorBox({x1: 0, y1: 0, x2: width, y2: height}));
    }
});

const MediaCarousel = GObject.registerClass(
class MediaCarousel extends St.Widget {
    _init() {
        super._init({style_class: 'chromeos-media-carousel', clip_to_allocation: true, reactive: true});
        this.add_accessible_state(Atk.StateType.HORIZONTAL);
        this._items = [];
        this._wheelDelta = 0;
        this._wheelTime = 0;
        this._scrolling = false;
        this._scrollTimeout = 0;
        this._scrollSamples = [];
        this._position = 0;
        this._states = [];
        this.selectedIndex = 0;
        St.Settings.get().connectObject('notify::enable-animations', () => this._syncAnimations(),
            'notify::reduced-motion', () => this._syncAnimations(), this);
        this.connect('destroy', () => {
            this._cancelScroll();
            this._stopTimeline();
            St.Settings.get().disconnectObject(this);
            this._items = [];
        });
    }

    setItems(items, selectedIndex) {
        this._cancelScroll();
        this._stopTimeline();
        for (const item of this._items) {
            if (!items.includes(item))
                item.destroy();
        }
        this._items = items;
        items.forEach((item, i) => {
            if (!item.get_parent())
                this.add_child(item);
            this.set_child_at_index(item, i);
        });
        this._setSelected(selectedIndex, true);
        this._position = selectedIndex;
        this._syncPosition();
    }

    _keylines(selectedIndex) {
        const count = this._items.length;
        const step = SLIVER_WIDTH + SLIVER_GAP;
        const end = selectedIndex === 0 || selectedIndex === count - 1;
        const heroWidth = count <= 1 ? MEDIA_CARD_WIDTH
            : end ? MEDIA_CARD_WIDTH - step : MEDIA_CARD_MIN_WIDTH;
        const heroX = selectedIndex > 0 ? step : 0;
        return this._items.map((_item, i) => ({
            x: i <= selectedIndex ? heroX - (selectedIndex - i) * step
                : heroX + heroWidth + SLIVER_GAP + (i - selectedIndex - 1) * step,
            width: i === selectedIndex ? heroWidth : SLIVER_WIDTH,
            contentWidth: heroWidth,
        }));
    }

    _keylinesAtPosition(position) {
        const end = Math.clamp(position, 0, Math.max(0, this._items.length - 1));
        const states = interpolateKeylines(this._keylines(Math.floor(end)), this._keylines(Math.ceil(end)),
            end - Math.floor(end));
        // Beyond either end keep the end's shapes and move them with the rubber band.
        for (const state of states)
            state.x -= (position - end) * ITEM_TRAVEL;
        return states;
    }

    _currentKeylines() {
        return this._states;
    }

    select(index, animate = true) {
        if (index < 0 || index >= this._items.length ||
            (animate && (this._scrolling || index === this.selectedIndex)))
            return;
        this._cancelScroll();
        this._slideTo(index, motionTime(300), STANDARD, animate);
        this._syncPosition();
    }

    _slideTo(index, duration, curve, animate = true) {
        this._stopTimeline();
        this._setSelected(index);
        const from = this._position;
        if (!animate || !this.mapped || !mediaAnimationsEnabled() || from === index) {
            this._position = index;
            return;
        }
        this._timeline = new Clutter.Timeline({actor: this, duration: adjustAnimationTime(duration),
            progress_mode: Clutter.AnimationMode.CUBIC_BEZIER});
        setTimelineBezier(this._timeline, ...curve);
        this._timeline.connectObject('new-frame', timeline => {
            this._position = from + (index - from) * timeline.get_progress();
            this._syncPosition();
        }, 'completed', () => this.finishSlide(), this);
        this._timeline.start();
    }

    _setSelected(index, force = false) {
        if (!force && index === this.selectedIndex)
            return;
        this.selectedIndex = index;
        this._items.forEach((item, i) => item.setSelected(i === index));
    }

    _syncPosition() {
        this._states = this._keylinesAtPosition(this._position);
        this._items.forEach((item, i) => {
            const state = this._states[i];
            item.visible = state.x < MEDIA_CARD_WIDTH && state.x + state.width > 0;
        });
        this._syncContentWidths();
        this.queue_relayout();
    }

    // Card content resizes with its mask (352 at the ends, 304 between), so nothing snaps
    // when a slide ends. Set from the frame/scroll callback, never from allocation.
    _syncContentWidths() {
        const states = this._currentKeylines();
        this._items.forEach((item, i) => item.setContentWidth(states[i].contentWidth));
    }

    // Touchpad scrolling follows the fingers on either axis; a wheel moves one player per notch.
    // Captured, so the seek and volume sliders don't swallow it: the popup has nothing else
    // to scroll, and two-finger swipes up and down are the habit on a touchpad.
    vfunc_captured_event(event) {
        if (event.type() !== Clutter.EventType.SCROLL || this._items.length < 2)
            return Clutter.EVENT_PROPAGATE;
        // Mutter sends every wheel step and touchpad unit both smooth and as a discrete copy;
        // only the smooth one moves the carousel.
        if (event.get_scroll_direction() !== Clutter.ScrollDirection.SMOOTH)
            return Clutter.EVENT_STOP;
        const [dx, dy] = event.get_scroll_delta();
        const time = event.get_time();
        const flags = event.get_scroll_finish_flags();
        if (event.get_scroll_source() === Clutter.ScrollSource.WHEEL) {
            if (flags) {
                this._wheelDelta = 0;
                return Clutter.EVENT_STOP;
            }
            if (time - this._wheelTime > 200)
                this._wheelDelta = 0;
            this._wheelTime = time;
            // Right and down are the next player.
            this._wheelDelta += Math.abs(dx) > Math.abs(dy) ? dx : dy;
            if (Math.abs(this._wheelDelta) >= 1) {
                this._step(Math.sign(this._wheelDelta));
                this._wheelDelta = 0;
            }
            return Clutter.EVENT_STOP;
        }
        if (!this._scrolling) {
            if (dx === 0 && dy === 0)
                return Clutter.EVENT_STOP;
            this._stopTimeline();
            this._scrolling = true;
            // A gesture keeps the axis it started on, so wobble on the other axis is ignored.
            this._scrollAxis = Math.abs(dx) >= Math.abs(dy) ? 'x' : 'y';
            this._scrollStart = Math.clamp(Math.round(this._position), 0, this._items.length - 1);
            const end = Math.clamp(this._position, 0, this._items.length - 1);
            // Keep unresisted travel separately, including when catching a rubber-band snap.
            this._scrollPosition = end + (this._position - end) / 0.3;
            this._scrollSamples = [{time, position: this._position}];
        }
        const finished = flags & (this._scrollAxis === 'x'
            ? Clutter.ScrollFinishFlags.HORIZONTAL : Clutter.ScrollFinishFlags.VERTICAL);
        // Scrolling right or down (natural scrolling: fingers left or up) shows the next player.
        this._scrollPosition += (this._scrollAxis === 'x' ? dx : dy) * 10 / ITEM_TRAVEL;
        this._position = rubberBandPosition(this._scrollPosition, this._items.length);
        this._setSelected(Math.clamp(Math.round(this._position), 0, this._items.length - 1));
        this._scrollSamples.push({time, position: this._position});
        while (this._scrollSamples.length > 1 && time - this._scrollSamples[0].time > 50)
            this._scrollSamples.shift();
        if (this._scrollTimeout)
            GLib.source_remove(this._scrollTimeout);
        this._scrollTimeout = 0;
        if (finished) {
            this._endScroll();
        } else {
            this._scrollTimeout = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 150, () => {
                this._scrollTimeout = 0;
                this._endScroll();
                this._syncPosition();
                return GLib.SOURCE_REMOVE;
            });
        }
        this._syncPosition();
        return Clutter.EVENT_STOP;
    }

    _endScroll() {
        const target = projectPosition(this._position, scrollVelocity(this._scrollSamples),
            this._scrollStart, this._items.length);
        this._cancelScroll();
        const duration = Math.min(300, motionTime(150 + 150 * Math.abs(target - this._position)));
        this._slideTo(target, duration, STANDARD_DECELERATE);
    }

    _cancelScroll() {
        if (this._scrollTimeout)
            GLib.source_remove(this._scrollTimeout);
        this._scrollTimeout = 0;
        this._scrolling = false;
        this._scrollSamples = [];
    }

    // The keylines aren't mirrored in RTL, so neither is the scroll direction.
    _step(delta) {
        this.select(Math.clamp(this.selectedIndex + delta, 0, this._items.length - 1));
    }

    finishSlide() {
        this._cancelScroll();
        this._stopTimeline();
        this._position = this.selectedIndex;
        this._syncPosition();
    }

    _syncAnimations() {
        if (this._timeline && !mediaAnimationsEnabled())
            this.finishSlide();
    }

    _stopTimeline() {
        if (!this._timeline)
            return;
        this._timeline.stop();
        this._timeline.disconnectObject(this);
        this._timeline.set_actor(null);
        this._timeline = null;
    }

    vfunc_get_preferred_width() {
        const width = MEDIA_CARD_WIDTH * St.ThemeContext.get_for_stage(global.stage).scale_factor;
        return [width, width];
    }

    vfunc_get_preferred_height() {
        const height = MEDIA_CARD_HEIGHT * St.ThemeContext.get_for_stage(global.stage).scale_factor;
        return [height, height];
    }

    vfunc_allocate(box) {
        this.set_allocation(box);
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const states = this._currentKeylines();
        this._items.forEach((item, i) => {
            if (!item.visible)
                return;
            const {x, width} = states[i];
            item.allocate(new Clutter.ActorBox({x1: x * scale, y1: 0,
                x2: (x + width) * scale, y2: box.get_height()}));
        });
    }
});

// The app icon becomes a playback disc on hover; the title marquees within a fixed fade.
export class MediaPill {
    constructor(extension, controller, onAudio) {
        this._controller = controller;
        this._onAudio = onAudio;
        this._mixer = Volume.getMixerControl();
        this.button = new PanelMenu.Button(1, 'Media controls');
        this.button.add_style_class_name('chromeos-media-pill-button');
        const box = new MediaPillBox({style_class: 'chromeos-media-pill'});
        this._icon = new St.Icon({y_align: Clutter.ActorAlign.CENTER});
        this._hoverPlayPause = new St.Button({style_class: 'chromeos-media-pill-play',
            child: new St.Icon({icon_size: 14}), can_focus: false, visible: false,
            accessible_name: 'Play or pause', y_align: Clutter.ActorAlign.CENTER});
        this._hoverPlayPause.connect('clicked', () => {
            const {player} = this._controller;
            if (player?.canPlay || player?.canPause)
                player.playPause();
        });
        // Pressing play/pause shouldn't also toggle the menu.
        this.button._clickGesture.connect('may-recognize', () =>
            !this._hoverPlayPause.visible || !this._hoverPlayPause.hover);
        const iconSlot = new St.Widget({style_class: 'chromeos-media-pill-icon',
            layout_manager: new Clutter.BinLayout(), y_align: Clutter.ActorAlign.CENTER});
        iconSlot.add_accessible_state(Atk.StateType.HORIZONTAL);
        iconSlot.add_child(this._icon);
        iconSlot.add_child(this._hoverPlayPause);
        this._clip = new LabelMarquee(new St.Label({min_width: 0}), {
            fadeWidth: 12, centered: true, maxWidth: 106, repeatOnHover: true,
            style_class: 'chromeos-media-pill-clip', x_expand: true, y_align: Clutter.ActorAlign.CENTER,
        });
        box.add_child(iconSlot);
        box.add_child(this._clip);
        this.button.add_child(box);
        this.button.menu.box.add_style_class_name('chromeos-media-pill-menu');
        addSoftShadow(this.button.menu.box, {radius: 28});
        // BoxPointer mirrors only arrow alignment: keep it at 1 for the trailing edge.
        const rtl = this.button.text_direction === Clutter.TextDirection.RTL;
        this.button.menu._arrowAlignment = 1;
        this.button.menu.setSourceAlignment(rtl ? 0 : 1);
        this.button.menu._boxPointer.setPosition(this.button, this.button.menu._arrowAlignment);
        this._carousel = new MediaCarousel();
        this.button.menu.box.add_child(this._carousel);
        this._cards = new Map();
        this._slivers = new Map();
        this.button.menu.connectObject('open-state-changed', (_menu, open) => this._syncPopup(open), this);
        Main.panel.addToStatusArea(`${extension.uuid}-media`, this.button);
        placeInStatusArea(this.button, 'media');
        this.button.connectObject('notify::hover', () => {
            this._syncIcon();
            this._syncMarqueeHover();
        }, this);
        St.Settings.get().connectObject('notify::enable-animations', () => this._clip.syncMarquee(),
            'notify::reduced-motion', () => this._clip.syncMarquee(), this);
        this._themeContext = St.ThemeContext.get_for_stage(global.stage);
        this._themeContext.connectObject('notify::scale-factor', () => {
            this._clip.queue_relayout();
            this._clip.syncMarquee();
            for (const sliver of this._slivers.values())
                sliver.clipEffect.set_uniform_float('clipRadius', 1, [28 * this._themeContext.scale_factor]);
            this._carousel.queue_relayout();
        }, this);
        controller.connectObject('changed', () => this._sync(), this);
        Shell.AppSystem.get_default().connectObject('installed-changed', () => this._syncIcon(), this.button);
        // The pill stays out of the lock and login screens' top bars.
        Main.sessionMode.connectObject('updated', () => this._sync(), this);
        this._shown = false;
        this.button.opacity = 0;
        this.button.hide();
        this._sync();
        stableTree(this.button);
    }

    _sync() {
        const {player} = this._controller;
        this._syncCards();
        // Nothing plays for the gdm user, but keep the login screen's top bar clear anyway.
        const hidden = Main.sessionMode.isLocked || Main.sessionMode.isGreeter;
        const titled = !!player?.trackTitle;
        this._setShown(titled && !hidden, hidden);
        this._syncIcon();
        this._syncMarqueeHover();
        if (!titled || hidden) {
            this.button.menu.close();
            return;
        }
        const rtl = this.button.get_text_direction() === Clutter.TextDirection.RTL;
        this._clip.setText(player.trackTitle, textIsRtl(player.trackTitle, rtl));
        this.button.accessible_name = `Media controls: ${player.trackTitle}`;
        const artists = player.trackArtists.join(', ');
        this.button._tooltipName = artists ? `${player.trackTitle} · ${artists}` : player.trackTitle;
    }

    _syncCards() {
        const {player, players, controls} = this._controller;
        const ordered = player ? [player, ...players.filter(candidate => candidate !== player)] : players;
        const orderedControls = ordered.map(candidate => controls.get(candidate));
        if (this._orderedControls?.length === orderedControls.length &&
            orderedControls.every((control, i) => control === this._orderedControls[i]))
            return;
        const selected = this._orderedControls?.[this._carousel.selectedIndex];
        this._orderedControls = orderedControls;
        const cards = new Map(), slivers = new Map();
        for (const control of orderedControls) {
            let card = this._cards.get(control);
            let sliver = this._slivers.get(control);
            if (!card) {
                card = new MediaCard(this._controller, control, () => this.button.menu.close(),
                    this._mixer, () => {
                        this.button.menu.close();
                        this._openAudio();
                    }, {preview: true});
                card.actor.add_style_class_name('chromeos-media-first');
                card.actor.add_style_class_name('chromeos-media-last');
                card.actor.style = 'width: auto;';
                sliver = new MediaSliver(card, () => {
                    const index = this._orderedControls.indexOf(control);
                    this._carousel.select(index);
                });
            }
            cards.set(control, card);
            slivers.set(control, sliver);
        }
        const index = this.button.menu.isOpen ? Math.max(0, orderedControls.indexOf(selected)) : 0;
        this._carousel.setItems([...slivers.values()], index);
        this._cards = cards;
        this._slivers = slivers;
    }

    // The title keeps scrolling while the card is open, after the pointer leaves the pill.
    _syncMarqueeHover() {
        const hidden = Main.sessionMode.isLocked || Main.sessionMode.isGreeter;
        this._clip.hovered = (this.button.hover || this.button.menu.isOpen) &&
            !!this._controller.player?.trackTitle && !hidden;
    }

    _syncPopup(open) {
        this._syncMarqueeHover();
        if (open)
            this._carousel.select(0, false);
        else
            this._carousel.finishSlide();
    }

    _openAudio() {
        if (this._audioIdleId)
            return;
        this._audioIdleId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._audioIdleId = 0;
            if (!Main.sessionMode.isLocked && !Main.sessionMode.isGreeter)
                this._onAudio();
            return GLib.SOURCE_REMOVE;
        });
    }

    // Keep the last title through brief metadata/player gaps, then fade and give up its space.
    _setShown(shown, immediate = false) {
        if (shown || immediate) {
            if (this._hideId)
                GLib.source_remove(this._hideId);
            this._hideId = 0;
        } else if (this._shown) {
            if (!this._hideId) {
                this._hideId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, PILL_HIDE_DELAY_MS, () => {
                    this._hideId = 0;
                    this._setShown(false, true);
                    return GLib.SOURCE_REMOVE;
                });
            }
            return;
        }
        if (this._shown === shown)
            return;
        this._shown = shown;
        const button = this.button;
        button.remove_transition('opacity');
        if (shown)
            button.show();
        easeActor(button, {
            opacity: shown ? 255 : 0,
            duration: PILL_FADE_MS,
            onComplete: shown ? undefined : () => button.hide(),
        }, shown ? STANDARD_DECELERATE : STANDARD_ACCELERATE);
    }

    _syncIcon() {
        const {player, playing} = this._controller;
        if (player)
            this._icon.gicon = appIcon(player);
        const action = !!(player?.canPlay || player?.canPause);
        const hovered = this.button.hover && action;
        this._icon.visible = !hovered;
        this._hoverPlayPause.visible = hovered;
        this._hoverPlayPause.reactive = hovered;
        this._hoverPlayPause.child.icon_name = playing
            ? 'media-playback-pause-symbolic' : 'media-playback-start-symbolic';
    }

    destroy() {
        this.button.disconnectObject(this);
        this.button.menu.disconnectObject(this);
        this._controller.disconnectObject(this);
        St.Settings.get().disconnectObject(this);
        Main.sessionMode.disconnectObject(this);
        this._themeContext.disconnectObject(this);
        if (this._audioIdleId)
            GLib.source_remove(this._audioIdleId);
        this._audioIdleId = 0;
        if (this._hideId)
            GLib.source_remove(this._hideId);
        this._hideId = 0;
        this._clip.hovered = false;
        this.button.remove_transition('opacity');
        removeSoftShadow(this.button.menu.box);
        this.button.destroy();
        this._cards.clear();
        this._slivers.clear();
    }
}

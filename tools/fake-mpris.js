// gjs -m tools/fake-mpris.js [--browser chromium|firefox]
// After Chromium's cover appears, call org.andromeda.TestPlayer.DeleteArt with
// gdbus to remove its temporary source and check that both cards retain the art.
import Cairo from 'cairo';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import System from 'system';

export const ROOT_XML = `<node><interface name="org.mpris.MediaPlayer2">
<property name="Identity" type="s" access="read"/>
<property name="CanRaise" type="b" access="read"/>
<property name="CanQuit" type="b" access="read"/>
<property name="HasTrackList" type="b" access="read"/>
<property name="SupportedUriSchemes" type="as" access="read"/>
<property name="SupportedMimeTypes" type="as" access="read"/>
<method name="Raise"/><method name="Quit"/>
</interface></node>`;
export const playerXml = browser => `<node><interface name="org.mpris.MediaPlayer2.Player">
<property name="PlaybackStatus" type="s" access="read"/>
<property name="Metadata" type="a{sv}" access="read"/>
${browser === 'firefox' ? '' : '<property name="Position" type="x" access="read"/>'}
<property name="Rate" type="d" access="readwrite"/>
<property name="MinimumRate" type="d" access="read"/>
<property name="MaximumRate" type="d" access="read"/>
<property name="Volume" type="d" access="readwrite"/>
<property name="CanControl" type="b" access="read"/>
<property name="CanGoNext" type="b" access="read"/>
<property name="CanGoPrevious" type="b" access="read"/>
<property name="CanPlay" type="b" access="read"/>
<property name="CanPause" type="b" access="read"/>
${browser === 'firefox' ? '' : '<property name="CanSeek" type="b" access="read"/>'}
<method name="PlayPause"/><method name="Play"/><method name="Pause"/>
<method name="Stop"/><method name="Next"/><method name="Previous"/>
<method name="Seek"><arg type="x" direction="in"/></method>
<method name="SetPosition"><arg type="o" direction="in"/><arg type="x" direction="in"/></method>
<signal name="Seeked"><arg type="x"/></signal>
</interface></node>`;

export class FakePlayer {
    constructor(browser = null, artUrl = '', clock = () => GLib.get_monotonic_time()) {
        this.browser = browser;
        this.artUrl = artUrl;
        this.clock = clock;
        this.index = 0;
        this._status = 'Playing';
        this._position = 0;
        this._start = clock();
        this.Rate = this.MinimumRate = this.MaximumRate = this.Volume = 1;
        this.CanControl = this.CanGoNext = this.CanGoPrevious = this.CanPlay = this.CanPause = true;
        this.CanSeek = browser !== 'firefox';
        this.CanRaise = this.CanQuit = this.HasTrackList = false;
        this.SupportedUriSchemes = ['file', 'https'];
        this.SupportedMimeTypes = ['audio/ogg'];
    }

    get busName() {
        const suffix = this.browser === 'chromium' ? `chromium.instance${new Gio.Credentials().get_unix_pid()}`
            : this.browser === 'firefox' ? `firefox.instance_${new Gio.Credentials().get_unix_pid()}` : 'andromeda_test';
        return `org.mpris.MediaPlayer2.${suffix}`;
    }
    get Identity() { return this.browser === 'chromium' ? 'Chromium' : this.browser === 'firefox' ? 'Mozilla Firefox' : 'Test player'; }
    get PlaybackStatus() { return this._status; }
    get Metadata() {
        return {'xesam:title': new GLib.Variant('s', ['First light', 'Four minute sky', 'Home again'][this.index]),
            'xesam:artist': new GLib.Variant('as', ['Andromeda test artist']),
            'mpris:length': new GLib.Variant('x', [180, 240, 150][this.index] * 1e6),
            'mpris:trackid': new GLib.Variant('o', `/org/andromeda/track/${this.index}`),
            'mpris:artUrl': new GLib.Variant('s', this.artUrl)};
    }
    get Position() {
        return Math.round(Math.min(this.Metadata['mpris:length'].unpack(), this._position +
            (this._status === 'Playing' ? this.clock() - this._start : 0)));
    }
    _changed(name, type, value) { this.exported?.emit_property_changed(name, new GLib.Variant(type, value)); }
    _state(status) {
        this._position = this.Position;
        this._start = this.clock();
        this._status = status;
        this._changed('PlaybackStatus', 's', status);
    }
    PlayPause() { this._state(this._status === 'Playing' ? 'Paused' : 'Playing'); }
    Play() { this._state('Playing'); }
    Pause() { this._state('Paused'); }
    Stop() { this._state('Stopped'); this.SetPosition(this.Metadata['mpris:trackid'].unpack(), 0); }
    _track(step) {
        this.index = (this.index + step + 3) % 3;
        this._position = 0;
        this._start = this.clock();
        this._changed('Metadata', 'a{sv}', this.Metadata);
        this.exported?.emit_signal('Seeked', new GLib.Variant('(x)', [0]));
    }
    Next() { this._track(1); }
    Previous() { this._track(-1); }
    Seek(offset) { this.SetPosition(this.Metadata['mpris:trackid'].unpack(), this.Position + offset); }
    SetPosition(trackId, position) {
        if (!this.CanSeek || trackId !== this.Metadata['mpris:trackid'].unpack()) return;
        this._position = Math.max(0, Math.min(position, this.Metadata['mpris:length'].unpack()));
        this._start = this.clock();
        this.exported?.emit_signal('Seeked', new GLib.Variant('(x)', [Math.round(this._position)]));
    }
    Raise() {}
    Quit() {}
}

function run() {
    if (ARGV.length === 1 && ARGV[0] === '--help') {
        print('Usage: gjs -m tools/fake-mpris.js [--browser chromium|firefox]');
        return;
    }
    const browser = ARGV.length === 2 && ARGV[0] === '--browser' ? ARGV[1] : null;
    if (ARGV.length && !['chromium', 'firefox'].includes(browser))
        throw new Error('Usage: gjs -m tools/fake-mpris.js [--browser chromium|firefox]');
    const directory = GLib.dir_make_tmp('andromeda-mpris-XXXXXX');
    const file = Gio.File.new_for_path(`${directory}/cover.png`);
    const surface = new Cairo.ImageSurface(Cairo.Format.ARGB32, 480, 480);
    const cr = new Cairo.Context(surface);
    cr.setSourceRGB(0.15, 0.35, 0.55); cr.paint();
    cr.setSourceRGB(0.9, 0.75, 0.4); cr.arc(240, 240, 140, 0, 2 * Math.PI); cr.fill();
    surface.writeToPNG(file.get_path()); cr.$dispose();
    const player = new FakePlayer(browser, browser === 'firefox'
        ? 'https://upload.wikimedia.org/wikipedia/commons/4/47/PNG_transparency_demonstration_1.png' : file.get_uri());
    const loop = new GLib.MainLoop(null, false), objects = [];
    const owner = Gio.bus_own_name(Gio.BusType.SESSION, player.busName, Gio.BusNameOwnerFlags.NONE, bus => {
        const root = Gio.DBusExportedObject.wrapJSObject(ROOT_XML, player);
        const playback = player.exported = Gio.DBusExportedObject.wrapJSObject(playerXml(browser), player);
        const cleanup = Gio.DBusExportedObject.wrapJSObject(`<node><interface name="org.andromeda.TestPlayer">
            <method name="DeleteArt"/></interface></node>`, {DeleteArt() {
            if (file.query_exists(null)) file.delete(null);
        }});
        for (const object of [root, playback, cleanup]) {
            object.export(bus, '/org/mpris/MediaPlayer2');
            objects.push(object);
        }
    }, () => {
        print(`${player.busName}: ${player.Identity} (Ctrl+C to stop)`);
        if (browser === 'chromium') print(`After the cover loads: gdbus call --session --dest ${player.busName} ` +
            '--object-path /org/mpris/MediaPlayer2 --method org.andromeda.TestPlayer.DeleteArt');
    }, () => { printerr('Could not own test player name'); loop.quit(); });
    const signals = [2, 15].map(signal => GLib.unix_signal_add(GLib.PRIORITY_DEFAULT, signal, () => {
        loop.quit(); return GLib.SOURCE_CONTINUE;
    }));
    try { loop.run(); } finally {
        for (const signal of signals) GLib.source_remove(signal);
        for (const object of objects) object.unexport();
        Gio.bus_unown_name(owner);
        if (file.query_exists(null)) file.delete(null);
        Gio.File.new_for_path(directory).delete(null);
    }
}

if (System.programInvocationName.endsWith('fake-mpris.js')) run();

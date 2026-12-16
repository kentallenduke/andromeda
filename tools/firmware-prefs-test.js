// Native GTK and fwupd on a private D-Bus and Broadway display. Optional: --shots <dir>.
import Gio from 'gi://Gio';
import GioUnix from 'gi://GioUnix';
import GLib from 'gi://GLib';

import {io} from '../lib/appColors.js';
import {FIRMWARE_DBUS, FIRMWARE_PATH, FIRMWARE_TEXT, firmwareDeviceSupported} from '../lib/firmwareUpdates.js';

const file = Gio.File.new_for_uri(import.meta.url);
const root = file.get_parent().get_parent();
const assert = (value, message) => { if (!value) throw new Error(message); };
const variant = (signature, value) => new GLib.Variant(signature, value);

function delay(ms) {
    return new Promise(resolve => GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
        resolve();
        return GLib.SOURCE_REMOVE;
    }));
}

async function waitFor(predicate, description, ms = 4000) {
    const until = GLib.get_monotonic_time() + ms * 1000;
    while (!predicate() && GLib.get_monotonic_time() < until)
        await delay(15);
    assert(predicate(), description);
}

function lineFrom(process) {
    const stream = new Gio.DataInputStream({base_stream: process.get_stdout_pipe(), close_base_stream: false});
    return stream.read_line_utf8(null)[0];
}

function removeTree(file) {
    if (file.query_file_type(Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null) === Gio.FileType.DIRECTORY) {
        const children = file.enumerate_children('standard::name', Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null);
        let info;
        while ((info = children.next_file(null)))
            removeTree(file.get_child(info.get_name()));
        children.close(null);
    }
    file.delete(null);
}

function bindingDenied(message) {
    return /bind|listen/i.test(message) && /Operation not permitted|Permission denied/.test(message);
}

function busId(bus) {
    return bus.call_sync('org.freedesktop.DBus', '/org/freedesktop/DBus', 'org.freedesktop.DBus', 'GetId',
        null, null, Gio.DBusCallFlags.NONE, 3000, null).deepUnpack()[0];
}

async function testReadAndRetry() {
    const code = new TextDecoder().decode(root.resolve_relative_path('lib/firmwarePreferences.js').load_contents(null)[1])
        .replace(/^import[^;]+;\n/gm, '').replace('export class', 'return class');
    const build = new Function('Gio', 'GLib', 'text', 'firmwareDeviceSupported', code);
    const Preferences = build(Gio, GLib, FIRMWARE_TEXT, firmwareDeviceSupported);
    const prefs = Object.create(Preferences.prototype);
    const quark = GLib.quark_from_string('firmware-prefs-test');
    const NOTHING_TO_DO = 1;
    prefs._fwupd = {Error: {NOTHING_TO_DO}, error_quark: () => quark};
    prefs._call = () => { throw new GLib.Error(quark, NOTHING_TO_DO, 'No devices found'); };
    assert((await prefs._getDevices(new Gio.Cancellable())).length === 0, 'GetDevices NothingToDo returns an empty list');

    const device = {DeviceId: 'original', Name: 'Receiver', Flags: 34, Guids: ['receiver-guid']};
    const other = {...device, DeviceId: 'replacement'};
    const update = {device, release: {Version: '1.2'}};
    let action;
    prefs._startInstall = retry => { action = `install ${retry.device.DeviceId}`; };
    prefs._confirm = retry => { action = `confirm ${retry.device.DeviceId}`; };
    prefs._failureReason = () => '';
    prefs._failed = (_update, error) => { action = error; };
    for (const [devices, Version, expected] of [
        [[other, device], '1.2', 'install original'],
        [[device], '1.3', 'confirm original'],
        [[other], '1.2', 'confirm replacement'],
        [[other, {...other, DeviceId: 'ambiguous'}], '1.2', FIRMWARE_TEXT.deviceUnavailable],
        [[], '1.2', FIRMWARE_TEXT.deviceUnavailable],
    ]) {
        action = null;
        prefs._getDevices = async () => devices.map(candidate => ({device: candidate}));
        prefs._getUpgrade = async entry => ({...entry, release: {Version}});
        await prefs._retryInstall(update, {sensitive: true});
        assert(action === expected, `Try again expected ${expected}, got ${action}`);
    }
    print('PASS: Firmware preferences empty device read and retry identity');
}

async function runPrivate(shots) {
    const broadway = GLib.find_program_in_path('gtk4-broadwayd');
    assert(broadway, 'gtk4-broadwayd is required for the native firmware preferences test');
    const directory = Gio.File.new_for_path(GLib.dir_make_tmp('firmware-prefs-XXXXXX'));
    const runtime = directory.get_path();
    const socket = directory.get_child('bus');
    const http = directory.get_child('http');
    const services = directory.get_child('services');
    const config = directory.get_child('bus.conf');
    const launcher = Gio.SubprocessLauncher.new(Gio.SubprocessFlags.NONE);
    const capture = Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE;
    let daemon = null;
    let display = null;
    let fake = null;
    let bus = null;
    try {
        services.make_directory(null);
        config.replace_contents(`<busconfig><type>session</type><listen>unix:path=${socket.get_path()}</listen>
            <servicedir>${services.get_path()}</servicedir>
            <policy context="default"><allow send_destination="*"/><allow receive_sender="*"/><allow own="*"/></policy>
            </busconfig>`, null, false, Gio.FileCreateFlags.NONE, null);
        launcher.set_flags(capture);
        daemon = launcher.spawnv(['dbus-daemon', `--config-file=${config.get_path()}`, '--nofork', '--print-address=1']);
        const address = lineFrom(daemon);
        if (!address) {
            const [, , failure] = daemon.communicate_utf8(null, null);
            if (bindingDenied(failure)) {
                print('SKIP: Firmware preferences native test cannot bind its private D-Bus socket');
                return;
            }
            throw new Error(failure.trim() || 'Private D-Bus daemon did not start');
        }
        assert(address.startsWith(`unix:path=${socket.get_path()},guid=`), 'D-Bus printed the private address');
        bus = Gio.DBusConnection.new_for_address_sync(address, Gio.DBusConnectionFlags.AUTHENTICATION_CLIENT |
            Gio.DBusConnectionFlags.MESSAGE_BUS_CONNECTION, null, null);
        const id = busId(bus);

        launcher.setenv('XDG_RUNTIME_DIR', runtime, true);
        launcher.setenv('XDG_CONFIG_HOME', directory.get_child('config').get_path(), true);
        launcher.setenv('DBUS_SYSTEM_BUS_ADDRESS', address, true);
        launcher.setenv('DBUS_SESSION_BUS_ADDRESS', address, true);
        launcher.unsetenv('FWUPD_DBUS_SOCKET');
        display = launcher.spawnv([broadway, `--unixsocket=${http.get_path()}`, ':23']);
        try {
            await waitFor(() => http.query_exists(null), 'Private Broadway display did not start', 2000);
        } catch (error) {
            display.force_exit();
            const [, , failure] = display.communicate_utf8(null, null);
            if (bindingDenied(failure)) {
                print('SKIP: Firmware preferences native test cannot bind its private Broadway display');
                return;
            }
            throw new Error(failure.trim() || error.message);
        }

        Gio.Subprocess.new(['glib-compile-schemas', `--targetdir=${runtime}`, root.get_child('schemas').get_path()],
            Gio.SubprocessFlags.NONE).wait_check(null);
        launcher.setenv('GDK_BACKEND', 'broadway', true);
        launcher.setenv('BROADWAY_DISPLAY', ':23', true);
        launcher.setenv('GSETTINGS_BACKEND', 'memory', true);
        launcher.setenv('GTK_A11Y', 'none', true);
        launcher.unsetenv('GTK_THEME');

        const run = (mode, ...args) => {
            launcher.set_flags(capture);
            const child = launcher.spawnv(['timeout', '65s', 'gjs', '-m', file.get_path(), '--child', mode, runtime, address, id, ...args]);
            const [, output, errors] = child.communicate_utf8(null, null);
            if (output)
                print(output.trimEnd());
            if (errors)
                printerr(errors.trimEnd());
            assert(child.get_successful(), `Firmware preferences scenario failed: ${mode}`);
            assert(!/AdwToastOverlay[^\n]* exceeds [^\n]* (?:width|size):|Gio\.DesktopAppInfo has been moved/.test(errors),
                'Settings fits the window and uses the GioUnix desktop app API');
            if (mode !== 'page')
                assert(!/WARNING|CRITICAL|ERROR/i.test(errors), 'unavailable fwupd emits no warning or error');
        };
        if (!shots)
            run('missing');
        launcher.set_flags(capture);
        fake = launcher.spawnv([root.resolve_relative_path('tools/fake-fwupd.py').get_path()]);
        assert(lineFrom(fake) === 'Ready', 'the fake fwupd owns the name on the private bus');
        if (shots) {
            if (!shots.query_exists(null))
                shots.make_directory_with_parents(null);
            for (const theme of ['light', 'dark']) {
                for (const layout of ['wide', '360', 'large-text', 'rtl'])
                    run('page', shots.get_path(), theme, layout);
            }
            return;
        }
        run('page');
        fake.send_signal(15);
        fake.wait_check(null);
        fake = null;

        services.get_child(`${FIRMWARE_DBUS}.service`).replace_contents(
            `[D-BUS Service]\nName=${FIRMWARE_DBUS}\nExec=/usr/bin/false\n`,
            null, false, Gio.FileCreateFlags.NONE, null);
        bus.call_sync('org.freedesktop.DBus', '/org/freedesktop/DBus', 'org.freedesktop.DBus', 'ReloadConfig',
            null, null, Gio.DBusCallFlags.NONE, 3000, null);
        run('masked');
    } finally {
        if (fake) {
            fake.send_signal(15);
            fake.wait(null);
        }
        if (bus && !bus.is_closed())
            bus.close_sync(null);
        for (const process of [display, daemon]) {
            if (process) {
                process.force_exit();
                process.wait(null);
            }
        }
        removeTree(directory);
    }
}

function descendants(widget) {
    const all = [widget];
    for (let child = widget.get_first_child(); child; child = child.get_next_sibling())
        all.push(...descendants(child));
    return all;
}

async function screenshotter(window, Gtk, directory, theme, layout, width, height) {
    const [{default: Graphene}, {default: Gsk}] = await Promise.all([import('gi://Graphene'), import('gi://Gsk?version=4.0')]);
    const bounds = new Graphene.Rect().init(0, 0, width, height);
    const renderer = new Gsk.CairoRenderer();
    return async id => {
        const variant = layout === 'wide' ? '' : `-${layout}`;
        const path = directory.get_child(`${id}-${theme}${variant}.png`).get_path();
        let node;
        // A dialog that just opened needs a few of Broadway's slow frames before it shows.
        await delay(id === 'F1' || id === 'F5' ? 2500 : 300);
        await waitFor(() => {
            if (!window.get_mapped() || window.get_width() !== width || window.get_height() !== height)
                return false;
            // Broadway stops its frame clock without a browser, so lay out and redraw the current state here.
            for (const widget of descendants(window))
                widget.queue_resize();
            window.allocate(width, height, -1, null);
            const snapshot = new Gtk.Snapshot();
            // A WidgetPaintable would return the last drawn frame.
            snapshot.render_background(window.get_style_context(), 0, 0, width, height);
            for (let child = window.get_first_child(); child; child = child.get_next_sibling())
                window.snapshot_child(child, snapshot);
            node = snapshot.to_node();
            return Boolean(node);
        }, `render ${id} at ${width}×${height}`);
        try {
            assert(renderer.realize_for_display(window.get_display()), 'realize the screenshot renderer');
            assert(renderer.render_texture(node, bounds).save_to_png(path), `save ${path}`);
        } finally {
            if (renderer.is_realized())
                renderer.unrealize();
        }
        print(`PASS: ${path} ${width}×${height}`);
    };
}

function checkPageWidth(Gtk, window, page, width, allocated = true) {
    const minimum = widget => widget.measure(Gtk.Orientation.HORIZONTAL, -1)[0];
    const minimumWidth = minimum(page.page);
    if (minimumWidth > width) {
        const sections = [page.lead, page.available, page.current, page.system, ...page.rows.map(({row}) => row)];
        const widths = sections.filter(widget => widget.visible)
            .map(widget => `${widget.title || 'page introduction'} ${minimum(widget)}px`).join(', ');
        throw new Error(`Firmware page minimum ${minimumWidth}px exceeds ${width}px (${widths})`);
    }
    const windowMinimum = minimum(window._overlay);
    assert(windowMinimum <= width, `Settings content minimum ${windowMinimum}px exceeds ${width}px`);
    if (!allocated)
        return;
    for (const {button} of page.buttons) {
        const [placed, bounds] = button.compute_bounds(page.page);
        assert(placed && bounds.get_width() >= minimum(button) && bounds.get_x() >= 0 &&
            bounds.get_x() + bounds.get_width() <= page.page.get_width(), 'Update button fits at its minimum width');
    }
}

async function native(mode, runtime, address, expectedId, output, theme, layout) {
    assert(address?.startsWith(`unix:path=${runtime}/bus,guid=`) &&
        GLib.getenv('DBUS_SYSTEM_BUS_ADDRESS') === address && GLib.getenv('FWUPD_DBUS_SOCKET') === null,
    'refusing to load fwupd without the exact private system bus started by this test');
    const bus = Gio.bus_get_sync(Gio.BusType.SYSTEM, null);
    assert(expectedId && busId(bus) === expectedId, 'Gio system bus is the private bus started by this test');
    const resource = GLib.get_system_data_dirs()
        .map(dir => `${dir}/gnome-shell/org.gnome.Shell.Extensions.src.gresource`)
        .find(path => GLib.file_test(path, GLib.FileTest.EXISTS));
    assert(resource, 'GNOME Shell preferences resource is installed');
    Gio.Resource.load(resource)._register();
    const [{default: Adw}, {default: Gtk}, {PreferencesPages}, {ASSISTANTS}, {SettingsWindow},
        {fillLegacyPreferencesWindow}] = await Promise.all([
        import('gi://Adw?version=1'), import('gi://Gtk?version=4.0'), import('../prefsPages.js'), import('../lib/assistants.js'),
        import('../settings/window.js'), import('../lib/prefsWindow.js'),
    ]);
    const metadata = JSON.parse(new TextDecoder().decode(root.get_child('metadata.json').load_contents(null)[1]));
    const schemas = Gio.SettingsSchemaSource.new_from_directory(runtime, Gio.SettingsSchemaSource.get_default(), false);
    const settings = new Gio.Settings({settings_schema: schemas.lookup(metadata['settings-schema'], true)});
    const application = new Adw.Application();
    application.register(null);
    const gtkSettings = Gtk.Settings.get_default();
    gtkSettings.gtk_enable_animations = false;
    const dpi = gtkSettings.gtk_xft_dpi > 0 ? gtkSettings.gtk_xft_dpi : 96 * 1024;
    if (output) {
        Adw.StyleManager.get_default().color_scheme = theme === 'dark' ? Adw.ColorScheme.FORCE_DARK : Adw.ColorScheme.FORCE_LIGHT;
        if (layout === 'large-text')
            gtkSettings.gtk_xft_dpi = Math.round(dpi * 1.5);
        if (layout === 'rtl')
            Gtk.Widget.set_default_direction(Gtk.TextDirection.RTL);
    }
    const inhibitors = new Set();
    let nextCookie = 1;
    function inhibit(_window, flags, reason) {
        assert(flags === (Gtk.ApplicationInhibitFlags.LOGOUT | Gtk.ApplicationInhibitFlags.SUSPEND) &&
            reason === FIRMWARE_TEXT.updatingFirmware && inhibitors.size === 0, 'inhibit logout and suspend exactly once');
        const cookie = nextCookie++;
        inhibitors.add(cookie);
        return cookie;
    }
    const uninhibit = cookie => assert(inhibitors.delete(cookie), 'release the active inhibitor');
    application.inhibit = inhibit;
    application.uninhibit = uninhibit;

    const options = {path: root.get_path(), uuid: metadata.uuid, metadata, assistants: ASSISTANTS};
    const pages = new PreferencesPages(options);
    const network = {
        network_available: true, network_metered: false,
        listeners: new Map(),
        connect(_signal, listener) {
            this.listeners.set(listener, listener);
            return listener;
        },
        disconnect(listener) { assert(this.listeners.delete(listener), 'network observer disconnected'); },
        goOnline(online) {
            this.network_available = online;
            for (const listener of this.listeners.values())
                listener();
        },
    };
    const createAbout = pages.createAboutPage.bind(pages);
    pages.createAboutPage = () => {
        const about = createAbout();
        pages._aboutFirmware._network = network;
        return about;
    };
    const openFromSearch = () => settings.set_string('prefs-initial-page', 'about/firmware-updates');
    if (mode !== 'page' || output && layout !== 'wide')
        openFromSearch(); // Broadway draws only the first frames, so these layouts open on the page.
    const window = new SettingsWindow(application, settings, pages);
    const width = layout === 'wide' || layout === 'rtl' ? 960 : 360;
    const height = output ? 768 : 620; // Broadway's virtual monitor is 768 px tall.
    window.set_default_size(width, height);
    const takeShot = output ? await screenshotter(window, Gtk, Gio.File.new_for_path(output), theme, layout, width, height) : null;
    window.present();
    if (mode !== 'page') {
        assert(!await pages.whenAboutReady('firmware') && !pages._aboutFirmware.group.visible &&
            window._contentNavigation.get_visible_page() === window._contentPage,
        'the unavailable daemon leaves both entry points hidden');
        window.close();
        print(`PASS: ${mode} fwupd leaves About without a firmware row or page`);
        return;
    }

    const call = (method, args = null, iface = 'org.andromeda.FakeFwupd') =>
        io(bus, 'call', 'call_finish', FIRMWARE_DBUS, FIRMWARE_PATH, iface, method, args, null,
            Gio.DBusCallFlags.NO_AUTO_START, 15000, null);
    const calls = async () => (await call('GetCalls')).recursiveUnpack()[0];
    const scenario = data => call('SetScenario', variant('(s)',
        [JSON.stringify(data).replace(/"Flags":"(\d+)"/g, '"Flags":$1')]));
    const receiver = {DeviceId: 'a'.repeat(40), Name: output ? 'Nova 3P USB Receiver' : 'Receiver <b>& Co.',
        Flags: '180143985094819874', // 34 with bits 55 and 57, like real devices. A JS Number would drop the low bits.
        Guid: ['8e5abdf1-d619-59d7-9c9d-21a0d38430e8'], Vendor: 'SteelSeries', Version: '1.1',
        Icon: ['missing-fixture-icon-symbolic']};
    const headset = {DeviceId: 'b'.repeat(40), Name: output ? 'Evolve2 75' : 'Headset', Flags: 34 + 2 ** 29, Version: '1.7',
        Icon: ['audio-headset-symbolic'], ...(output && {Vendor: 'Jabra'})};
    const mouse = {DeviceId: 'c'.repeat(40), Name: output ? 'Aerox 3 Wireless Mouse' : 'Mouse', Flags: 34,
        Vendor: output ? 'SteelSeries' : 'Maker', Icon: ['input-mouse-symbolic'], ...(output && {Version: '1.11.4'})};
    const internal = {DeviceId: 'd'.repeat(40), Name: 'Internal', Version: '1.0', Flags: '180143985094819875'};
    const critical = {Version: '1.2', Urgency: 4, Description: output
        ? '<p>Improves wireless stability and fixes intermittent audio dropouts.</p><ul><li>Improved reconnect behavior.</li></ul>'
        : '<p>First &amp; second</p><ul><li>&lt;b&gt;</li></ul>'};
    const releases = {[receiver.DeviceId]: [critical, {Version: '9.0', Urgency: 4}],
        [headset.DeviceId]: [{Version: '1.8', Urgency: 3}], [mouse.DeviceId]: 'NotSupported'};
    const use = (overrides = {}) => scenario({devices: [mouse, headset, receiver, internal], releases, ...overrides});
    const fw = () => pages._aboutFirmware;
    const page = () => fw()?._page;
    const step = () => fw()?._dialog?.step;
    const dialog = () => fw()._dialog.dialog;
    const stepIcon = () => descendants(dialog()).find(widget => widget.has_css_class('andromeda-firmware-dialog-icon'));
    const textIn = (widget, text) => descendants(widget).some(child => child instanceof Gtk.Label && child.label === text);
    const buttonIn = (widget, text) => descendants(widget).find(child => child instanceof Gtk.Button && child.label === text);
    const click = (widget, text) => {
        const button = buttonIn(widget, text);
        assert(button?.sensitive, `button is enabled: ${text}`);
        button.emit('clicked');
    };
    const update = (id = receiver.DeviceId) => {
        const row = page().buttons.find(({device}) => device.DeviceId === id);
        assert(row?.button.sensitive, 'the fixture Update button is enabled');
        row.button.emit('clicked');
    };
    const expect = name => waitFor(() => step() === name, `install dialog reaches ${name}`);
    const dismiss = async text => {
        click(dialog(), text);
        await waitFor(() => !step(), 'the dialog closes');
    };
    const loaded = predicate => waitFor(() => page() && !fw()._check && predicate(), 'firmware page has the expected list');
    const reconnect = {AppstreamId: 'org.freedesktop.fwupd.request.remove-replug'};

    if (takeShot) {
        await use({request: reconnect, install: {stepMs: 1000}});
        if (layout === 'wide') {
            window._pageList.select_row(window._pageRows.get('about'));
            await waitFor(() => fw()._state === 'ready' && fw()._badge.label === '2', 'About is ready to capture');
            await takeShot('P1');
            fw()._row.activate();
        }
        await loaded(() => page().buttons.length === 2 && page().buttons[0].button.get_width() > 0);
        checkPageWidth(Gtk, window, page(), width);
        await takeShot('P2');
        if (layout === '360') {
            update();
            await takeShot('F1');
            await dismiss('Cancel');
        } else if (layout === 'wide') {
            await use({releases: {}});
            await loaded(() => !page().available.visible && page().current.visible);
            await takeShot('S1');
            await use({devices: []});
            await loaded(() => page().empty.visible);
            await takeShot('S2');
            await use({devices: [headset, {...receiver, Problems: 1}], battery: {BatteryLevel: 12, BatteryThreshold: 20}});
            await loaded(() => page().battery.card.visible);
            await takeShot('S3');
            await use({request: reconnect, install: {stepMs: 1000}});
            await loaded(() => !page().battery.card.visible && page().buttons.length === 2);
            network.goOnline(false);
            await takeShot('S4');
            network.goOnline(true);
            update();
            await takeShot('F1');
            click(dialog(), 'Update');
            await waitFor(() => fw()._dialog.progress?.percentage === 62, 'install reaches 62%');
            await takeShot('F2');
            await expect('request');
            await takeShot('F3');
            await expect('done');
            await takeShot('F4');
            await dismiss('Done');
            await use({install: {error: 'Write', message: 'Fixture write error'}});
            await loaded(() => page().buttons.length === 2);
            update();
            click(dialog(), 'Update');
            await expect('failed');
            await takeShot('F5');
            await dismiss('Close');
        }
        window.close();
        return;
    }

    await use({devicesDelayMs: 20000});
    openFromSearch();
    const slow = fw();
    assert(!slow.group.visible && !page(), 'About keeps the row and page hidden during its initial GetDevices');
    await waitFor(() => slow._client === null && slow._fwupd, 'GetDevices expires after its 10 second deadline', 12000);
    assert(!await slow.ready && !slow.group.visible && !page(), 'a nonresponsive GetDevices leaves the row hidden');
    window._pageList.select_row(window._pageRows.get('top-bar'));

    await use({devices: []});
    openFromSearch();
    await loaded(() => page().empty.visible);
    assert(fw().group.visible && fw()._row.subtitle === 'No supported devices' && page().emptyCheck.sensitive,
        'no devices at startup shows the About row and S2');
    await use();
    await loaded(() => page().buttons.length === 2);
    assert(window._split.collapsed && window._split.show_content && window._contentNavigation.get_visible_page() === page().page,
        'a running Settings deep link works with the sidebar collapsed');
    assert(fw()._row.subtitle === `1 critical update for ${receiver.Name}` && fw()._badge.label === '2' &&
        fw()._badge.visible && !fw()._row.use_markup, 'P1 shows a plain-text critical subtitle and total count');
    assert((await calls()).FeatureFlags === 656, 'fwupd requests and show-problems feature flags are set');
    assert(settings.get_int64('firmware-last-check') > 0 && page().checked.label.startsWith('Checked today at '),
        'the page records and formats a finished check');
    const [first, second] = page().rows.map(({row}) => row);
    assert(first.title === receiver.Name && !first.use_markup && first.expanded &&
        first.icon_name === 'media-removable-symbolic' && second.title === headset.Name &&
        first.subtitle.includes('1.1 → 1.2') && !first.subtitle.includes('9.0') &&
        textIn(first, 'First & second\n\n• <b>') &&
        descendants(first).some(child => child instanceof Gtk.Label && child.label === 'Critical' && child.has_css_class('error')) &&
        page().buttons[0].button.has_css_class('suggested-action') && !page().buttons[1].button.has_css_class('suggested-action'),
    'P2 sorts critical first, uses the first offered release, and shows plain notes, a tag and a fallback icon');
    assert(page().system.visible === Boolean(GioUnix.DesktopAppInfo.new('org.gnome.Software.desktop')),
        'the system firmware group depends on Software being installed');
    await waitFor(() => page().buttons[0].button.get_width() > 0, 'Update is allocated');
    checkPageWidth(Gtk, window, page(), 360);
    gtkSettings.gtk_xft_dpi = Math.round(dpi * 1.5);
    Gtk.Widget.set_default_direction(Gtk.TextDirection.RTL);
    // Broadway stops drawing without a browser, so this measures only. The Large Text shots check the allocation.
    checkPageWidth(Gtk, window, page(), 360, false);
    assert(first.get_direction() === Gtk.TextDirection.RTL && first.subtitle.includes('\u20661.1 → 1.2\u2069'),
        'RTL mirrors the page while keeping the version sequence left to right');
    Gtk.Widget.set_default_direction(Gtk.TextDirection.LTR);
    gtkSettings.gtk_xft_dpi = dpi;

    page().page.activate_action('navigation.pop', null);
    await waitFor(() => !page(), 'back navigation returns to About');
    fw()._row.activate();
    await loaded(() => page().buttons.length === 2);
    await use({devices: [mouse]});
    await loaded(() => !page().available.visible && page().current.visible);
    assert(fw()._row.subtitle === 'Up to date' && page().lead.visible, 'S1 shows the up-to-date group');
    await use({devices: [{...mouse, Flags: 35}]});
    await loaded(() => page().empty.visible && !page().current.visible);
    assert(fw()._row.subtitle === 'No supported devices' && page().emptyCheck.sensitive && !page().system.visible &&
        page().empty.icon_name === 'media-removable-symbolic',
        'S2 shows Check Now and the empty state');
    const checks = (await calls()).GetRemotes;
    page().emptyCheck.emit('clicked');
    await loaded(() => page().empty.visible);
    assert((await calls()).GetRemotes > checks, 'Check Now asks for the catalog even with no supported device');

    await use({devices: [headset, {...receiver, Problems: 1}], battery: {BatteryLevel: 12, BatteryThreshold: 20}});
    await loaded(() => page().battery.card.visible);
    assert(page().battery.message.label.includes('above 20%') && page().buttons.every(({button}) => !button.sensitive),
        'S3 shows the daemon system threshold and disables all Update buttons');
    await use({devices: [headset, {...receiver, Flags: 32, Problems: 4, BatteryThreshold: 45}]});
    await loaded(() => !page().battery.card.visible && page().rows[0].row.subtitle.includes('45%'));
    assert(!page().buttons[0].button.sensitive && page().buttons[1].button.sensitive, 'a problem disables only its own Update');
    const checkedBefore = settings.get_int64('firmware-last-check');
    network.goOnline(false);
    assert(page().offline.card.visible && page().offline.message.label.includes('This list is from today at') &&
        page().buttons.every(({button}) => !button.sensitive) && page().rows.length === 2 &&
        settings.get_int64('firmware-last-check') === checkedBefore, 'S4 retains the list and time and disables updates');
    network.goOnline(true);
    await use({request: reconnect, install: {stepMs: 200}});
    await loaded(() => page().buttons.every(({button}) => button.sensitive));

    update(headset.DeviceId);
    assert(stepIcon().child.icon_name === 'audio-headset-symbolic' && stepIcon().child.pixel_size === 32 &&
        textIn(dialog(), 'You can keep using it during the update. Keep it plugged in and your computer on.'),
        'F1 explains usable-during-update devices');
    await dismiss('Cancel');
    update();
    assert(dialog().title === `Update ${receiver.Name}?` && dialog().content_width === 340 &&
        textIn(dialog(), 'It stops working until the update finishes. Keep it plugged in and your computer on.'),
    'F1 confirms with a device-specific title, fixed content width and interruption warning');
    click(dialog(), 'Update');
    await expect('updating');
    const originalDialog = dialog();
    assert(page().buttons.every(({button}) => !button.sensitive) && inhibitors.size === 1 && !page().page.can_pop,
        'F2 locks the page and inhibits logout and suspend');
    let toast;
    const overlay = fw()._dialog.overlay;
    const addToast = overlay.add_toast.bind(overlay);
    overlay.add_toast = message => {
        toast = message.title;
        addToast(message);
    };
    assert(!dialog().close(), 'the dialog refuses to close during F2');
    window.close();
    assert(window.get_mapped() && toast === FIRMWARE_TEXT.waitForUpdate, 'the window refuses to close during F2 with a toast');
    await waitFor(() => fw()._dialog.progress?.percentage === 62, 'F2 reports daemon progress');
    const {bar, progressLabel, percentageLabel} = fw()._dialog;
    assert(stepIcon().child.icon_name === 'media-removable-symbolic' && bar.get_next_sibling() === progressLabel.get_parent() &&
        progressLabel.get_next_sibling() === percentageLabel && percentageLabel.label === '62%',
    'F2 shows the device icon and places the progress status below the bar');
    await expect('request');
    const reconnectCard = descendants(dialog()).find(widget => widget.has_css_class('card'));
    const reconnectIcons = descendants(reconnectCard).filter(widget => widget instanceof Gtk.Image);
    assert(dialog() === originalDialog && dialog().title === 'Reconnect your device' &&
        stepIcon().child.icon_name === 'media-removable-symbolic' &&
        reconnectIcons.map(image => image.icon_name).join() === 'media-removable-symbolic,view-refresh-symbolic,computer-symbolic' &&
        descendants(dialog()).some(widget => widget instanceof Adw.Spinner) &&
        textIn(dialog(), `Unplug ${receiver.Name}, then plug it back in to finish the update.`), 'F3 shows a matching replug request');
    await expect('updating');
    await expect('done');
    assert(dialog() === originalDialog && inhibitors.size === 0 &&
        stepIcon().has_css_class('success') && stepIcon().child.icon_name === 'object-select-symbolic' &&
        textIn(dialog(), `${receiver.Name} now has version 1.2.`), 'F4 reports success and releases the inhibitor');
    await loaded(() => page().buttons.length === 1);
    await dismiss('Done');

    await use({request: {DeviceId: headset.DeviceId, AppstreamId: 'org.freedesktop.fwupd.replug-power'},
        install: {error: 'Write', message: 'Fixture write error', stepMs: 125}});
    await loaded(() => page().buttons.length === 2);
    update();
    let requests = 0;
    const showStep = fw()._showStep.bind(fw());
    fw()._showStep = (name, ...args) => {
        requests += Number(name === 'request');
        return showStep(name, ...args);
    };
    click(dialog(), 'Update');
    await expect('failed');
    assert(requests === 0 && inhibitors.size === 0 && buttonIn(dialog(), 'Copy details') &&
        stepIcon().has_css_class('error') && stepIcon().child.icon_name === 'dialog-warning-symbolic' &&
        textIn(dialog(), 'Unplug the device, plug it back in and try again.'), 'F5 ignores other devices and offers recovery');
    click(dialog(), 'Copy details');
    const details = await io(dialog().get_clipboard(), 'read_text_async', 'read_text_finish', null);
    assert(details === `${receiver.Name}\n1.1 → 1.2\nFixture write error`, 'F5 copies the device, versions and daemon error');
    const renamed = {...receiver, DeviceId: 'd'.repeat(40)};
    await use({devices: [headset, renamed], releases: {...releases, [renamed.DeviceId]: [critical]},
        request: {RequestKind: 1, UpdateMessage: 'Finished <b>& safe'}});
    const installs = (await calls()).Install;
    click(dialog(), 'Try again');
    await expect('confirm');
    assert((await calls()).Install === installs, 'Try again waits for confirmation when the device ID changes');
    click(dialog(), 'Update');
    await expect('done');
    assert(textIn(dialog(), 'Finished <b>& safe'), 'the confirmed update shows a plain-text POST request in F4');
    await dismiss('Done');

    await use({install: {error: 'AuthFailed'}});
    await loaded(() => page().buttons.length === 2);
    update();
    click(dialog(), 'Update');
    await expect('confirm');
    assert(inhibitors.size === 0, 'dismissed authorization returns to F1 and releases the inhibitor');
    await dismiss('Cancel');

    await use();
    update();
    await use({devices: [headset]});
    click(dialog(), 'Update');
    await expect('failed');
    assert(inhibitors.size === 0, 'unplugging the device before confirming reaches F5 and releases the inhibitor');
    await dismiss('Close');

    await use({install: {stepMs: 400}});
    window._pageList.select_row(window._pageRows.get('top-bar'));
    assert(!fw() && !network.listeners.size && window._contentNavigation.get_visible_page() === window._contentPage,
        'sidebar navigation pops Firmware updates and drops its watchers');
    const external = call('StartInstall', variant('(s)', [receiver.DeviceId]));
    await delay(875);
    openFromSearch();
    await expect('updating');
    assert(fw()._install.observing && inhibitors.size === 1, 'opening during an external install follows the active device');
    await waitFor(() => fw()._dialog?.progress?.percentage > 0, 'an observed install restores daemon progress');
    await external;
    await loaded(() => !step() && page().buttons.length === 1);
    assert(inhibitors.size === 0, 'an observed install releases the inhibitor and reloads at idle');
    window.close();

    await use();
    openFromSearch();
    const freshPages = new PreferencesPages(options);
    const freshWindow = new SettingsWindow(application, settings, freshPages);
    freshWindow.present();
    await waitFor(() => freshWindow._contentNavigation.get_visible_page().tag === 'firmware-updates',
        'a fresh Settings window opens directly to Firmware updates');
    freshWindow.close();

    openFromSearch();
    // The Shell's legacy preferences window is opened by a service without a Gtk.Application.
    const originalInhibit = Gtk.Application.prototype.inhibit;
    const originalUninhibit = Gtk.Application.prototype.uninhibit;
    Gtk.Application.prototype.inhibit = function (window, flags, reason) {
        assert(!window.get_application() && this.is_registered, 'the legacy path registers its inhibitor application');
        return inhibit(window, flags, reason);
    };
    Gtk.Application.prototype.uninhibit = uninhibit;
    const legacy = new Adw.PreferencesWindow();
    fillLegacyPreferencesWindow({getSettings: () => settings, ...options}, legacy);
    legacy.present();
    const activeDialog = () => legacy.get_visible_dialog();
    await waitFor(() => descendants(legacy).some(widget =>
        widget instanceof Adw.NavigationPage && widget.tag === 'firmware-updates' && widget.get_mapped()),
    'fresh legacy preferences opens the firmware deep link');
    const legacyPage = descendants(legacy).find(widget =>
        widget instanceof Adw.NavigationPage && widget.tag === 'firmware-updates');
    await waitFor(() => buttonIn(legacyPage, 'Update')?.sensitive, 'legacy firmware page checks the fake daemon');
    click(legacyPage, 'Update');
    click(activeDialog(), 'Update');
    legacy.close();
    assert(legacy.get_mapped() && inhibitors.size === 1, 'legacy window also refuses to close during F2');
    await waitFor(() => activeDialog()?.title === FIRMWARE_TEXT.installed, 'legacy install reaches F4');
    click(activeDialog(), 'Done');
    await waitFor(() => !activeDialog(), 'legacy dialog closes');
    legacy.close();
    assert(inhibitors.size === 0, 'legacy releases the inhibitor on completion');
    Gtk.Application.prototype.inhibit = originalInhibit;
    Gtk.Application.prototype.uninhibit = originalUninhibit;
    print('PASS: Firmware P1/P2, S1–S4, F1–F5, startup and live navigation, retry, requests, unplug and close guards');
}

if (ARGV[0] === '--child') {
    await native(...ARGV.slice(1));
} else {
    assert(!ARGV.length || (ARGV.length === 2 && ARGV[0] === '--shots' && ARGV[1]),
        'Usage: gjs -m tools/firmware-prefs-test.js [--shots <dir>]');
    await testReadAndRetry();
    await runPrivate(ARGV.length ? Gio.File.new_for_commandline_arg(ARGV[1]) : null);
}

#!/usr/bin/env python3
"""Usage: HW_PROFILE=PROFILE tools/hw-ui-drive.py OUTDIR, on the nested session bus."""

import argparse
from concurrent.futures import ThreadPoolExecutor
import json
import math
import os
from pathlib import Path
import sys
import time

from gi.repository import Gio, GLib
from PIL import Image, ImageDraw, ImageFont

from hw_profiles import KEYBOARD_BUS, KEYBOARD_INTERFACE, KEYBOARD_PATH, PROFILES

SHELL = 'org.gnome.Shell'
SCREENSHOT = SHELL + '.Screenshot'
FRAMES = (0.3, 0.6, 1.0)
SETTLE = 3.0
EVAL_CONTEXT = """
    const indicator = Main.panel?.statusArea.quickSettings;
    const menu = indicator?.menu;
    const extension = Main.extensionManager?.lookup('andromeda@kent');
    const features = extension?.stateObj?._features;
    const qs = features?.get('quick-settings');
    const edit = qs?._edit;
    const drawer = features?.get('app-drawer');
    const network = indicator?._network;
    const power = indicator?._powerProfiles?.quickSettingsItems[0];
    const keyboard = indicator?._backlight?.quickSettingsItems[0];
    const battery = qs?._system?.powerToggle;
    const batteryButton = qs?._toolbar?.get_children().find(
        child => child.has_style_class_name('andromeda-qs-battery'));
"""


def wait_until(deadline):
    time.sleep(max(0, deadline - time.monotonic()))


def require(value, message):
    if not value:
        raise RuntimeError(message)


def connect():
    flags = Gio.DBusConnectionFlags.AUTHENTICATION_CLIENT | Gio.DBusConnectionFlags.MESSAGE_BUS_CONNECTION
    return Gio.DBusConnection.new_for_address_sync(os.environ['DBUS_SESSION_BUS_ADDRESS'], flags, None, None)


class Shell:
    def __init__(self, out):
        self.out = out
        self.bus = connect()
        # Shell allows only one screenshot in flight per D-Bus sender. Separate
        # senders keep PNG encoding from delaying the next frame request.
        self.frame_buses = [connect() for _ in FRAMES]

    def eval(self, code, timeout=5000):
        source = '(() => {' + EVAL_CONTEXT + code + '})()'
        success, result = self.bus.call_sync(
            SHELL, '/org/gnome/Shell', SHELL, 'Eval', GLib.Variant('(s)', (source,)),
            GLib.VariantType.new('(bs)'), Gio.DBusCallFlags.NO_AUTO_START, timeout, None,
        ).unpack()
        if not success:
            raise RuntimeError(f'Eval: {result or "unsafe mode is required"}')
        return json.loads(result) if result else None

    def ready(self, profile):
        charge = profile.charge
        nm_state = {None: 0, 'offline': 20, 'wifi': 70, 'ethernet': 70}[profile.network]
        expected = {
            'privateSettings': True, 'startup': False, 'quickSettings': True,
            'panelReveal': True, 'drawer': True, 'powerSaverReady': True,
            'batteryPresent': bool(charge) if profile.power_mode else None,
            'batteryCharge': charge if charge else None,
            'stockBatteryTile': bool(charge), 'batteryTile': bool(charge),
            'power': profile.power_mode, 'wifi': profile.network == 'wifi',
            'wired': profile.network == 'ethernet', 'nm': nm_state,
            'keyboard': bool(profile.keyboard_steps),
        }
        deadline = time.monotonic() + 90
        while True:
            try:
                state = self.eval("""
                    return {
                        privateSettings: GLib.getenv('GSETTINGS_BACKEND') === 'keyfile',
                        startup: Main.layoutManager?._startingUp,
                        quickSettings: !!qs?._toolbar,
                        panelReveal: !!features?.get('panel-menu-reveal')?._enabled,
                        drawer: !!drawer?._enabled,
                        powerSaverReady: !!extension?.stateObj?.powerSaver?.ready,
                        batteryPresent: battery?._proxy?.IsPresent ?? null,
                        batteryCharge: battery?.visible ? battery._proxy.Percentage : null,
                        stockBatteryTile: battery?.visible ?? null,
                        batteryTile: batteryButton?.visible ?? null,
                        power: power?.visible ? power._proxy.ActiveProfile : null,
                        wifi: !!network?._wirelessToggle?.visible,
                        wired: !!network?._wiredToggle?.visible,
                        nm: network?._client?.get_state() ?? 0,
                        keyboard: !!keyboard?.visible,
                    };
                """, timeout=2000)
                if state == expected:
                    break
                detail = ', '.join(f'{key}={state.get(key)} (expected {value})'
                                   for key, value in expected.items() if state.get(key) != value)
            except (GLib.Error, RuntimeError) as error:
                detail = str(error)
            require(time.monotonic() < deadline, f'Shell readiness: {detail}')
            time.sleep(0.25)
        for variable, label, code in (
            ('NESTED_SCALE', 'monitor scale', 'global.display.get_monitor_scale(Main.layoutManager.primaryIndex)'),
            ('NESTED_TEXT_SCALE', 'text scale',
             "new Gio.Settings({schema_id: 'org.gnome.desktop.interface'}).get_double('text-scaling-factor')"),
        ):
            requested = os.environ.get(variable)
            if requested:
                actual = self.eval(f'return {code};')
                require(isinstance(actual, (int, float)) and math.isclose(actual, float(requested), abs_tol=0.01),
                        f'Shell {label} is {actual}, expected {requested}')
        settings = self.eval("""
            return import('gi://St').then(({default: St}) => {
                const settings = St.Settings.get();
                const andromeda = extension.stateObj;
                // Keep Power Saver selected while allowing motion in the captures.
                if (andromeda.powerSaver.active) {
                    andromeda._syncAnimations(false);
                    new Gio.Settings({schema_id: 'org.gnome.desktop.interface'})
                        .set_boolean('enable-animations', true);
                    const reveal = features.get('panel-menu-reveal');
                    reveal._motion = () => reveal._enabled && settings.enable_animations &&
                        settings.reduced_motion !== St.ReducedMotion.REDUCE;
                }
                settings.slow_down_factor = 2.5;
                return settings.slow_down_factor;
            });
        """)
        require(settings == 2.5, 'Shell did not apply the requested animation slowdown')
        deadline = time.monotonic() + 2
        while not self.eval("return import('gi://St').then(({default: St}) => St.Settings.get().enable_animations);"):
            require(time.monotonic() < deadline, 'Shell animations are disabled')
            time.sleep(0.1)

    def check_keyboard(self, profile):
        steps = profile.keyboard_steps
        use_slider = steps >= 4
        expected = {
            'steps': steps, 'sliderVisible': use_slider, 'discreteVisible': not use_slider,
            'levels': None if use_slider else steps, 'visibleButtons': None if use_slider else steps,
            'controlMapped': True,
        }

        def check_brightness(brightness, wait=0):
            wanted = expected | {
                'brightness': brightness, 'value': brightness, 'checked': brightness > 0,
                'selectedButton': None if use_slider else math.floor(brightness * (steps - 1) / 100 + 0.5),
            }
            deadline = time.monotonic() + wait
            while True:
                state = self.eval("""
                    const slider = keyboard?._sliderItem;
                    const discrete = keyboard?._discreteItem;
                    if (!keyboard?._proxy || !slider || !discrete)
                        throw new Error('Keyboard tile is missing the stock backlight proxy or menu controls');
                    const control = slider.visible ? slider : discrete;
                    const buttons = discrete.get_children().filter(child => child.visible);
                    return {
                        steps: keyboard._proxy.Steps ?? null,
                        brightness: keyboard._proxy.Brightness ?? null,
                        checked: keyboard.checked,
                        sliderVisible: slider.visible,
                        discreteVisible: discrete.visible,
                        levels: discrete.visible ? discrete.nLevels ?? null : null,
                        visibleButtons: discrete.visible ? buttons.length : null,
                        selectedButton: discrete.visible ? buttons.findIndex(child => child.button?.checked) : null,
                        controlMapped: control.mapped,
                        value: Math.round(control.value),
                    };
                """)
                differences = [f'{key}={state.get(key)} (expected {value})'
                               for key, value in wanted.items() if state.get(key) != value]
                if not differences:
                    return
                require(time.monotonic() < deadline, 'Keyboard backlight: ' + ', '.join(differences))
                time.sleep(0.1)

        check_brightness(profile.keyboard_brightness)
        brightness = 70 if use_slider else 0
        self.bus.call_sync(
            KEYBOARD_BUS, KEYBOARD_PATH, 'org.freedesktop.DBus.Properties', 'Set',
            GLib.Variant('(ssv)', (KEYBOARD_INTERFACE, 'Brightness', GLib.Variant('i', brightness))),
            GLib.VariantType.new('()'), Gio.DBusCallFlags.NO_AUTO_START, 5000, None,
        )
        check_brightness(brightness, wait=5)

    def screenshot(self, bus, filename, deadline):
        wait_until(deadline)
        path = self.out / filename
        success, saved = bus.call_sync(
            SCREENSHOT, '/org/gnome/Shell/Screenshot', SCREENSHOT, 'Screenshot',
            GLib.Variant('(bbs)', (False, False, str(path))), GLib.VariantType.new('(bs)'),
            Gio.DBusCallFlags.NO_AUTO_START, 15000, None,
        ).unpack()
        require(success and path.is_file() and saved == str(path), f'Screenshot failed for {filename}')
        return path


def scenes(profile):
    main_open = 'menu.open(); return menu.isOpen;'
    main_visible = 'return menu.isOpen && menu.actor.mapped && !qs._shadeReveal.running;'
    yield 'quick-settings', 'Quick Settings', False, main_open, main_visible

    yield ('tiles', 'Edit tiles', True,
           'if (!edit) return "Tile editor unavailable"; edit.enter(); return true;',
           'return !!edit && edit.editing && !edit.transitioning;')

    def page(name, label, item):
        return (name, label, True,
                f'const tile = {item}; tile.menu.open(); return tile.menu.isOpen;',
                f'const tile = {item}; return tile.menu.isOpen && tile.menu.box.mapped && !qs._details.transitioning;')

    if not profile.power_mode:
        yield 'power', 'Power controls absent', False, main_open, main_visible
    else:
        yield page('power', 'Battery and power mode' if profile.charge else 'Power mode', 'power')
    if profile.network == 'wifi':
        yield page('network', 'Wi-Fi', 'network._wirelessToggle')
    elif profile.network == 'ethernet':
        yield page('network', 'Wired connections', 'network._wiredToggle')
    else:
        yield 'network', 'Network controls absent', False, main_open, main_visible
    if profile.keyboard_steps:
        yield page('keyboard-backlight', 'Keyboard backlight', 'keyboard')

    # Closing Quick Settings reveals the unobstructed top bar and desktop.
    yield ('top-bar', 'Top bar', True, 'menu.close(); return true;',
           'return Main.panel.mapped && !menu.actor.mapped;')
    yield ('app-drawer', 'App drawer', False, 'drawer.open(); return drawer.isOpen;',
           'return drawer.isOpen && drawer._actor.mapped && !drawer._timeline;')


def render_sheet(out, profile, shots):
    width, height, gap, label = 800, 500, 20, 34
    columns = 2
    rows = (len(shots) + columns - 1) // columns
    sheet = Image.new('RGB', (columns * (width + gap) + gap, gap + label + rows * (height + label + gap)), '#17202a')
    draw = ImageDraw.Draw(sheet)
    font = ImageFont.load_default(size=18)
    draw.text((gap, gap), f'Andromeda hardware profile   {profile}', fill='white', font=font)
    for index, (title, path) in enumerate(shots):
        x = gap + index % columns * (width + gap)
        y = gap + label + index // columns * (height + label + gap)
        with Image.open(path) as image:
            image.thumbnail((width, height), Image.Resampling.LANCZOS)
            sheet.paste(image, (x + (width - image.width) // 2, y + (height - image.height) // 2))
        draw.text((x, y + height + 6), title, fill='white', font=font)
    sheet.save(out / 'sheet.png')


def run_scene(shell, pool, scene, profile):
    name, title, preopen, open_code, settled_code = scene
    errors = []
    opened = False
    count = 0
    settled = None
    try:
        if preopen:
            require(shell.eval('menu.open({animate: false}); return menu.isOpen;'), 'Quick Settings did not open')
            time.sleep(0.15)
        result = shell.eval(open_code)
        if result == 'Tile editor unavailable':
            raise RuntimeError(result)
        opened = result is True
        require(opened, 'Scene did not open')
        start = time.monotonic()
        frames = [
            pool.submit(shell.screenshot, bus, f'{name}-frame-{index}.png', start + delay)
            for index, (bus, delay) in enumerate(zip(shell.frame_buses, FRAMES), 1)
        ]
        for frame in frames:
            try:
                frame.result()
                count += 1
            except (GLib.Error, RuntimeError) as error:
                errors.append(str(error))
        wait_until(start + SETTLE)
        deadline = start + 6
        while not shell.eval(settled_code):
            require(time.monotonic() < deadline, 'Scene did not settle')
            time.sleep(0.1)
        settled = shell.screenshot(shell.bus, f'{name}-settled.png', time.monotonic())
        count += 1
        if name == 'keyboard-backlight':
            shell.check_keyboard(profile)
    except (GLib.Error, RuntimeError) as error:
        errors.append(str(error))
    finally:
        try:
            shell.eval("""
                if (drawer?.isOpen) drawer.close(false);
                if (edit?.editing) edit.leave(false);
                if (menu?.isOpen) menu.close({animate: false});
            """)
            time.sleep(0.15)
        except (GLib.Error, RuntimeError) as error:
            errors.append(f'Closing scene: {error}')
    entry = f'{name} opened={"yes" if opened else "no"} shots={count}/4'
    if errors:
        entry += ' | ' + ' | '.join(' '.join(error.splitlines()) for error in errors)
    return (title, settled) if settled else None, entry, count == 4 and not errors


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('outdir', type=Path)
    args = parser.parse_args()
    profile_name = os.environ.get('HW_PROFILE')
    if profile_name not in PROFILES:
        parser.error('HW_PROFILE must name a hardware profile')
    if 'DBUS_SESSION_BUS_ADDRESS' not in os.environ or 'DBUS_SYSTEM_BUS_ADDRESS' not in os.environ:
        parser.error('Run this on the private nested buses via hw-nested.sh')
    out = args.outdir.resolve()
    out.mkdir(parents=True, exist_ok=True)
    profile = PROFILES[profile_name]
    shots = []
    passed = True
    with (out / 'log.txt').open('w', encoding='utf-8') as log:
        try:
            shell = Shell(out)
            shell.ready(profile)
        except (GLib.Error, RuntimeError) as error:
            detail = ' '.join(str(error).splitlines())
            for name, *_ in scenes(profile):
                print(f'{name} opened=no shots=0/4 | {detail}', file=log)
            print(f'FAIL hardware UI: {detail}', file=sys.stderr)
            return 1
        with ThreadPoolExecutor(max_workers=len(FRAMES)) as pool:
            for scene in scenes(profile):
                shot, entry, ok = run_scene(shell, pool, scene, profile)
                print(entry, file=log, flush=True)
                print('PASS' if ok else 'FAIL', entry, flush=True)
                if shot:
                    shots.append(shot)
                passed &= ok
    # A debugging hook: after the scenes, OUTDIR/eval.js runs once in Shell, then
    # OUTDIR/eval-after.js runs 5 s later; their results go to eval.json.
    probe = out / 'eval.js'
    if probe.exists():
        results = {}
        for name in ('eval.js', 'eval-after.js'):
            path = out / name
            if not path.exists():
                continue
            if name == 'eval-after.js':
                time.sleep(5)
            try:
                results[name] = shell.eval(path.read_text(encoding='utf-8'), timeout=15000)
            except (GLib.Error, RuntimeError) as error:
                results[name] = {'error': str(error)}
        (out / 'eval.json').write_text(json.dumps(results, indent=1), encoding='utf-8')
    if shots:
        render_sheet(out, profile_name, shots)
    return 0 if passed else 1


if __name__ == '__main__':
    sys.exit(main())

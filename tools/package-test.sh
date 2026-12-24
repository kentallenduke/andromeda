#!/usr/bin/bash
# Build and install only into a disposable DESTDIR. Never needs root.
set -euo pipefail
if [[ $EUID -eq 0 ]]; then
    echo 'Run tools/package-test.sh without root.' >&2
    exit 1
fi
SRC=$(dirname "$(dirname "$(realpath "$0")")")
# /tmp is RAM: a build tree there that a killed run leaves behind holds ~350 MB of memory. Use disk.
TEMP_ROOT=${XDG_CACHE_HOME:-$HOME/.cache}/andromeda-tests
mkdir -p "$TEMP_ROOT"
TEMP=$(mktemp -d -p "$TEMP_ROOT" package-test.XXXXXX)
trap 'rm -rf -- "$TEMP"' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

python3 -I "$SRC/tools/package-cursors-test.py"

mkdir "$TEMP/without-vendor"
cp "$SRC/meson.build" "$SRC/meson.options" "$TEMP/without-vendor"
expect_setup_error() {
    local message=$1
    shift
    if meson setup "$@" >"$TEMP/setup.log" 2>&1 || ! grep -Fq -- "$message" "$TEMP/setup.log"; then
        cat "$TEMP/setup.log" >&2
        exit 1
    fi
}
expect_setup_error 'Andromeda Connect needs its vendored crates. Run tools/vendor-connect.sh first (it needs a network connection and cargo), or configure with -Dconnect=disabled to build without Swoop Share and Phone Link.' \
    "$TEMP/missing-vendor" "$TEMP/without-vendor" --prefix=/usr
expect_setup_error 'Andromeda installs into /usr only; configure with --prefix=/usr' \
    "$TEMP/wrong-prefix" "$SRC" --prefix=/usr/local
echo 'PASS: Meson rejects missing vendored crates and /usr/local'

# Keep the test build and staging directory outside the source.
if ! meson setup "$TEMP/build" "$SRC" --prefix=/usr --libexecdir=libexec "$@" >"$TEMP/setup.log" 2>&1; then
    cat "$TEMP/setup.log" >&2
    exit 1
fi
# Model a previous helper installation at the very same destination.
python3 -I - "$TEMP" <<'PY'
import json
from pathlib import Path
import sys

temporary = Path(sys.argv[1])
paths = json.loads((temporary / 'build/paths.json').read_text())
extension = temporary / 'stage' / Path(paths['extension']).relative_to('/')
extension.mkdir(parents=True)
(extension / '.andromeda-admin-copy').write_text('previous helper copy')
sound = extension.parents[2] / 'sounds/andromeda-os'
sound.mkdir(parents=True)
(sound / '.andromeda-managed').write_text('previous helper copy')
(sound / 'stale-test.oga').write_text('stale file')
stereo = temporary / 'sound-stereo'
stereo.mkdir(mode=0o755)
(stereo / 'outside-stage.oga').write_text('outside the staging tree')
(sound / 'stereo').symlink_to(stereo, target_is_directory=True)
marker = extension / 'sounds/andromeda-os/stereo/trash-empty.disabled'
marker.parent.mkdir(parents=True)
marker.write_text('stale mute marker')
for relative in ('icons/stale-test-symbolic.svg', 'stale-dir/old.js'):
    stale = extension / relative
    stale.parent.mkdir()
    stale.write_text('stale file')
outside = temporary / 'outside-stage.js'
outside.write_text('outside the staging tree')
(extension / 'stale-link.js').symlink_to(outside)
datadir = extension.parents[2]
wallpaper = datadir / 'backgrounds/andromeda'
wallpaper.mkdir(parents=True)
(wallpaper / 'stale-wallpaper.jxl').write_text('stale file')
retired_name = 'andromeda-prism-ember.xml'
for name in (retired_name, 'prism-light.jxl', 'prism-dark.jxl', 'ember-light.jxl', 'ember-dark.jxl'):
    (wallpaper / name).write_text('retired wallpaper')
templates = datadir / 'andromeda'
templates.mkdir()
(templates / retired_name).write_text('retired template')
(templates / 'unrelated.txt').write_text('unrelated data')
(wallpaper.parent / 'unrelated.jpg').write_text('unrelated wallpaper')
picker = datadir / 'gnome-background-properties'
picker.mkdir()
(picker / 'unrelated.xml').write_text('unrelated picker entry')
PY
if ! meson install -C "$TEMP/build" --destdir "$TEMP/stage" >"$TEMP/install.log" 2>&1; then
    cat "$TEMP/install.log" >&2
    exit 1
fi
if [[ -d $TEMP/stage/usr/share/icons/Andromeda ]]; then
    (set +o pipefail; find "$TEMP/stage/usr/share/icons/Andromeda" -type l | head)
fi

# Obtain the configured directories, including any libexec or data overrides.
python3 -I - "$SRC" "$TEMP" <<'PY'
import json
import importlib.machinery
import importlib.util
import io
import os
from pathlib import Path
import re
import runpy
import stat
import subprocess
import sys
from types import SimpleNamespace
from unittest.mock import Mock, patch
import xml.etree.ElementTree as ET

sys.dont_write_bytecode = True
source, temporary = map(Path, sys.argv[1:])
sys.path.insert(0, str(source / 'helper'))
from treehash import tree_entries, tree_files
from browser_packages import CHROMIUM_ID, CRX_NAME, XPI_NAME, manifest_version, xpi_version

stage = temporary / 'stage'
paths = json.loads((temporary / 'build/paths.json').read_text())
options = json.loads(subprocess.check_output(
    ['meson', 'introspect', '--buildoptions', str(temporary / 'build')], text=True))
options = {option['name']: option['value'] for option in options}
prefix = Path(options['prefix'])
datadir = prefix / options['datadir']
libexecdir = prefix / options['libexecdir']


def staged(path):
    return stage / Path(path).relative_to('/')


def command(*arguments, **kwargs):
    return subprocess.check_output([str(arg) for arg in arguments], text=True, **kwargs).strip()


extension = staged(paths['extension'])
for name in ('AGENTS.md', 'meson.build', 'meson.options', 'cursors', 'build', 'tests'):
    assert not (extension / name).exists(), name
hidden = list(extension.rglob('.*'))
assert not hidden, hidden
for name in ('README.md', 'LICENSE', 'NOTICE.md', 'gdm-install.sh', 'andromeda-rambler.py', 'rambler_cleanup.py',
             'andromeda-voice.py', 'data/voice-requirements.txt', 'lib/translationVoice.js',
             'data/rambler-requirements.txt', 'magic-pointer-local.js', 'local-answer/answer.js', 'local-answer/view.js',
             'local-answer/style.js', 'local-answer/inputPrivacy.js',
             'lib/rewrite.js', 'lib/selectedText.js', 'lib/quickInsertRewrite.js',
             'lib/quickInsertSheet.js',
             'screen-saver-film.js', 'data/screen-saver/scenes.json', 'data/screen-saver/galaxy.jpg',
             'lib/clipboardPaste.js'):
    assert (extension / name).is_file(), name
assert (extension / 'data/rambler-requirements.txt').read_bytes() == (source / 'data/rambler-requirements.txt').read_bytes()
assert (extension / 'data/voice-requirements.txt').read_bytes() == (source / 'data/voice-requirements.txt').read_bytes()
theme = staged(datadir / 'icons/Andromeda')
if options['cursors'] == 'enabled' or theme.exists():
    for name in ('index.theme', 'cursor.theme'):
        assert (theme / name).is_file(), name
    aliases = [path for path in (theme / 'cursors').iterdir() if path.is_symlink()]
    assert aliases and all(path.is_file() and not path.readlink().is_absolute() for path in aliases), aliases
    for path in theme.rglob('*'):
        if not path.is_dir() and not path.is_symlink():
            assert stat.S_IMODE(path.stat().st_mode) == 0o644, path
    print(f'PASS: staged cursor theme keeps {len(aliases)} relative alias symlinks')
themed = Path('icons/themed/google-photos-symbolic.svg')
assert (extension / themed).read_bytes() == (source / themed).read_bytes()
for name in ('andromeda-apps.svg', 'andromeda-quick-share.svg'):
    icon = Path('icons') / name
    assert (extension / icon).read_bytes() == (source / icon).read_bytes(), icon
for name in ('Caveat-VF.ttf', 'Fredoka-VF.ttf', 'OFL-Caveat.txt', 'OFL-Fredoka.txt'):
    font = Path('fonts') / name
    assert (extension / font).read_bytes() == (source / font).read_bytes(), font
sound_theme = Path('sounds/andromeda-os')
packaged_sound = staged(datadir / sound_theme)
assert (packaged_sound / 'stereo').is_symlink()
assert (temporary / 'sound-stereo/outside-stage.oga').is_file()
sound_files = tree_files(source / sound_theme)
muted = {file.name for file in sound_files if file.match('stereo/*.disabled')}
assert muted
for target in (packaged_sound, extension / sound_theme):
    assert {file.name for file in target.glob('stereo/*.disabled')} == muted
for relative in sound_files:
    file = source / sound_theme / relative
    assert (extension / sound_theme / relative).read_bytes() == file.read_bytes(), file
    assert (packaged_sound / relative).read_bytes() == file.read_bytes(), file
for stale in (packaged_sound / 'stale-test.oga',
              extension / sound_theme / 'stereo/trash-empty.disabled',
              extension / 'icons/stale-test-symbolic.svg', extension / 'stale-dir',
              extension / 'stale-link.js'):
    assert not stale.exists() and not stale.is_symlink(), stale
assert (temporary / 'outside-stage.js').is_file()
assert (extension / 'schemas/gschemas.compiled').is_file()
assert not (packaged_sound / '.andromeda-managed').exists()
assert not (extension / '.andromeda-admin-copy').exists(), 'Package installs must never claim helper ownership'

wallpaper_dir = Path('backgrounds/andromeda')
picker = Path('gnome-background-properties/andromeda.xml')
slideshow = wallpaper_dir / 'andromeda-outline.xml'
wallpaper_destination = datadir / slideshow
slides = {wallpaper_dir / f'{art}-beta-outline-{variant}.jxl'
          for art in ('prism', 'ember') for variant in ('light', 'dark')}
slides.add(wallpaper_dir / 'andromeda-outline-day.jxl')
wallpaper_files = slides | {picker}
for relative in wallpaper_files:
    wallpaper = staged(datadir / relative)
    assert wallpaper.read_bytes() == (source / 'data' / relative).read_bytes(), relative
    assert stat.S_IMODE(wallpaper.stat().st_mode) == 0o644, relative
assert set(staged(datadir / wallpaper_dir).iterdir()) == {
    staged(datadir / relative) for relative in slides | {slideshow}}
assert {path.name for path in staged(datadir / 'andromeda').glob('*.xml')} == {slideshow.name}
assert staged(datadir / 'andromeda/unrelated.txt').read_text() == 'unrelated data'
assert staged(datadir / 'backgrounds/unrelated.jpg').read_text() == 'unrelated wallpaper'
assert staged(datadir / picker.parent / 'unrelated.xml').read_text() == 'unrelated picker entry'
picker_xml = ET.parse(staged(datadir / picker)).getroot()
assert picker_xml.tag == 'wallpapers'
(entry,) = picker_xml.findall('wallpaper')
wallpaper_calendar = staged(libexecdir / 'andromeda/wallpaper-calendar.py')
system_units = Path('/usr/lib/systemd/system')
wallpaper_unit = staged(system_units / 'andromeda-wallpaper.service')
wallpaper_wants = staged(system_units / 'graphical.target.wants/andromeda-wallpaper.service')
assert wallpaper_wants.is_symlink() and wallpaper_wants.resolve() == wallpaper_unit
unit_lines = wallpaper_unit.read_text().splitlines()
assert 'Before=display-manager.service' in unit_lines and 'Type=oneshot' in unit_lines
publish = runpy.run_path(str(wallpaper_calendar))['publish']
assert entry.get('deleted') == 'false' and entry.findtext('name') == '01 Andromeda Outline'
assert Path(entry.findtext('filename')) == wallpaper_destination
assert [entry.findtext(tag) for tag in ('options', 'shade_type', 'pcolor', 'scolor')] == [
    'zoom', 'solid', '#000000', '#000000']
template_destination = datadir / 'andromeda' / slideshow.name
wallpaper_template = staged(template_destination)
template_bytes = (source / 'data' / slideshow).read_bytes()
assert wallpaper_template.read_bytes() == template_bytes
assert stat.S_IMODE(wallpaper_template.stat().st_mode) == 0o644
exec_start = (f'ExecStart=/usr/bin/python3 -I {libexecdir}/andromeda/wallpaper-calendar.py '
              f'{template_destination} {wallpaper_destination}')
assert [line for line in unit_lines if line.startswith('ExecStart=')] == [exec_start]
rendered = staged(wallpaper_destination)
assert stat.S_IMODE(rendered.stat().st_mode) == 0o644
# 13 months of the template's daily slides (2 comments/elements aside).
daily = sum(element.tag in ('transition', 'static') for element in ET.parse(wallpaper_template).getroot())
staged_xml = ET.parse(rendered).getroot()
assert staged_xml.tag == 'background' and len(staged_xml) > daily * 385, 'Meson installs a generated calendar'
image_paths = {str(datadir / relative) for relative in slides}


def wallpaper_image_paths(xml):
    return {path.text for image in xml.iter() if image.tag in ('file', 'from', 'to')
            for path in image.findall('size') or [image]}


assert wallpaper_image_paths(staged_xml) == image_paths
assert all(staged(path).is_file() for path in image_paths)
render = ('python3', '-I', wallpaper_calendar, wallpaper_template, rendered,
          '--zone', 'America/New_York', '--date', '2026-12-01')
command(*render)
assert stat.S_IMODE(rendered.stat().st_mode) == 0o644
slideshow_xml = ET.parse(rendered).getroot()
assert slideshow_xml.tag == 'background'
assert slideshow_xml.findtext('starttime/year') == '2026' and slideshow_xml.findtext('starttime/day') == '30'
assert daily * 385 < len(slideshow_xml) < daily * 412
assert wallpaper_image_paths(slideshow_xml) == image_paths
generated = rendered.read_bytes()
# 2026-11-30 06:00 in New York: the instant the Shell side matches against GNOME's loaded start time.
assert generated.startswith(b'<background><!-- andromeda-calendar start=1796036400 -->'), generated[:80]
identity = rendered.stat()
command(*render)
assert rendered.stat().st_ino == identity.st_ino and rendered.stat().st_mtime_ns == identity.st_mtime_ns
wallpaper_template.write_text(
    '<background><starttime><hour>6</hour><minute>0</minute><second>0</second></starttime></background>')
try:
    command(*render, stderr=subprocess.PIPE)
except subprocess.CalledProcessError:
    assert rendered.read_bytes() == generated and rendered.stat().st_ino == identity.st_ino
else:
    raise AssertionError('The installer accepted an invalid wallpaper template')
wallpaper_template.write_bytes(template_bytes)
before = set(rendered.parent.iterdir())
with patch.dict(publish.__globals__, fsync=Mock(side_effect=OSError('disk full'))):
    try:
        publish(rendered, generated + b'\n')
    except OSError as error:
        assert str(error) == 'disk full'
    else:
        raise AssertionError('Calendar publication ignored a failed write')
assert rendered.read_bytes() == generated and rendered.stat().st_ino == identity.st_ino
assert set(rendered.parent.iterdir()) == before, 'Calendar publication cleans up the temporary file'
manifest = command('python3', '-I', source / 'packaging/extension-files.py', source)
for relative in (Path('backgrounds'), picker.parent):
    directory = Path('data') / relative
    assert not (extension / directory).exists(), directory
    assert all(not Path(line.split('\t')[1]).is_relative_to(directory) for line in manifest.splitlines()), directory
assert {Path(line.split('\t')[1]).name for line in manifest.splitlines()}.isdisjoint(
    path.name for path in slides | {slideshow})
print('PASS: the staged upgrade removes the retired wallpapers and template and keeps Outline, its boot calendar and picker')

override_destination = datadir / 'glib-2.0/schemas/20_andromeda.gschema.override'
override = staged(override_destination)
assert override.is_file() and stat.S_IMODE(override.stat().st_mode) == 0o644, override
assert override.read_bytes() == (
    b"# Googlebook windows have minimize, maximize and close. A user's own choice still wins.\n"
    b"[org.gnome.desktop.wm.preferences]\n"
    b"button-layout='appmenu:minimize,maximize,close'\n"
    b"\n[org.gnome.desktop.background]\n"
    b"picture-uri='file:///usr/share/backgrounds/andromeda/andromeda-outline.xml'\n"
    b"picture-uri-dark='file:///usr/share/backgrounds/andromeda/andromeda-outline.xml'\n"
    b"\n[org.gnome.desktop.screensaver]\n"
    b"picture-uri='file:///usr/share/backgrounds/andromeda/andromeda-outline.xml'\n"
    b"\n# Ubuntu's installer blanks both, because its tiling assistant binds Super+Up and Super+Down. Andromeda turns that off.\n"
    b"[org.gnome.desktop.wm.keybindings:ubuntu]\n"
    b"maximize=['<Super>Up']\n"
    b"unmaximize=['<Super>Down', '<Alt>F5']\n"
), override
assert not (override.parent / 'gschemas.compiled').exists(), 'DESTDIR must skip system schema compilation'
assert not list(stage.rglob('install-manifest.json')), 'DESTDIR must skip the direct install manifest'
print('PASS: DESTDIR stages the system window button and wallpaper defaults with mode 0644')

stock_schemas = Path('/usr/share/glib-2.0/schemas')
schema_files = [stock_schemas / name for name in (
    'org.gnome.desktop.enums.xml', 'org.gnome.desktop.wm.preferences.gschema.xml',
    'org.gnome.desktop.background.gschema.xml', 'org.gnome.desktop.screensaver.gschema.xml')]
missing = [str(file) for file in schema_files if not file.is_file()]
if not missing:
    schemas = temporary / 'system-schemas'
    schemas.mkdir()
    for file in (*schema_files, override):
        (schemas / file.name).write_bytes(file.read_bytes())
    command('glib-compile-schemas', '--strict', '--dry-run', schemas)
    print('PASS: the override compiles with the stock window, background and screensaver schemas')
else:
    print(f'SKIP: missing stock schemas: {", ".join(missing)}')

# Exercise the finalizer with only build-info.json missing from the install list.
build = temporary / 'build'
install_list = build / 'meson-info/intro-installed.json'
original_list = install_list.read_text()
destinations = json.loads(original_list)
build_info_destination = str(Path(paths['extension']) / 'build-info.json')
assert build_info_destination in destinations.values()
assert str(override_destination) in destinations.values()
promotion_files = {
    'promotionPreferences.js', 'promote.sh', 'promote.py', 'release-notes.py', 'promotion-notify.js',
    'org.gnome.Andromeda.Promotion.desktop', 'org.gnome.Andromeda.Promotion.service',
    'andromeda-promote.service', 'andromeda-promote.timer',
}
assert not promotion_files.intersection(Path(dest).name for dest in destinations.values())
assert not any(path.name in promotion_files for path in stage.rglob('*'))
cli_destination = Path(paths['extension']) / 'uninstall-cli.js'
assert staged(cli_destination).read_bytes() == (source / cli_destination.name).read_bytes()
installed_paths = runpy.run_path(str(source / 'packaging/install-manifest.py'))['installed_paths']
assert str(cli_destination) in installed_paths(build, [], []), cli_destination
print('PASS: the uninstall CLI is staged and included in the direct install manifest paths')
stale_file = extension / 'stale-test.js'
stale_file.write_text('stale file')
try:
    install_list.write_text(json.dumps({src: dest for src, dest in destinations.items()
                                        if dest != build_info_destination}))
    result = subprocess.run(
        [sys.executable, '-I', source / 'packaging/compile-schemas.py', 'glib-compile-schemas',
         paths['extension'], datadir / sound_theme, wallpaper_destination],
        env={**os.environ, 'DESTDIR': str(stage), 'MESON_BUILD_ROOT': str(build),
             'MESON_SOURCE_ROOT': str(source)}, capture_output=True, text=True)
finally:
    install_list.write_text(original_list)
assert result.returncode == 0, result.stderr
assert 'Warning: could not list installed files; stale files kept' in result.stderr, result.stderr
assert (extension / 'build-info.json').is_file()
assert stale_file.is_file()
stale_file.unlink()
print('PASS: An incomplete Meson install list keeps build-info.json and skips pruning')

# Exercise live finalization with both system sound roots redirected into the stage.
local_prefix = staged('/usr/local')
local_sound = local_prefix / 'share' / sound_theme
finalizer = temporary / 'compile-schemas.py'
finalizer_source = (source / 'packaging/compile-schemas.py').read_text()
assert finalizer_source.count("Path('/usr/local')") == 1
finalizer.write_text(finalizer_source.replace("Path('/usr/local')", f'Path({str(local_prefix)!r})'))
live_build = temporary / 'finalizer-build'
live_list = live_build / 'meson-info/intro-installed.json'
live_list.parent.mkdir(parents=True)
live_list.write_text(json.dumps({src.replace(str(build), str(live_build), 1): str(staged(dest))
                                 for src, dest in destinations.items()}))
finalize_env = {**os.environ, 'MESON_BUILD_ROOT': str(live_build), 'MESON_SOURCE_ROOT': str(source)}
finalize_env.pop('DESTDIR', None)
finalize = [sys.executable, '-I', finalizer, 'glib-compile-schemas']
finalize_live = [*finalize, extension, packaged_sound, staged(wallpaper_destination)]
local_stereo = local_sound / 'stereo'
local_stereo.mkdir(parents=True)
(local_sound / 'index.theme').write_text('stale helper theme')
local_marker = local_sound / '.andromeda-managed'
removed = f'Removed stale {local_sound}'
assert removed not in command(*finalize_live, env=finalize_env) and local_sound.is_dir()
local_marker.write_text('helper copy')
outside_sound = temporary / 'sound-stereo/outside-stage.oga'
sound_link = local_stereo / 'linked.oga'
sound_link.symlink_to(outside_sound)
assert removed not in command(*finalize_live, env=finalize_env) and sound_link.is_symlink()
sound_link.unlink()
assert removed not in command(*finalize, paths['extension'], datadir / sound_theme, wallpaper_destination,
                              env={**finalize_env, 'DESTDIR': str(stage), 'MESON_BUILD_ROOT': str(build)})
assert local_marker.is_file()
local_sound.chmod(0o555)
try:
    result = subprocess.run(finalize_live, env=finalize_env, capture_output=True, text=True, check=True)
    assert removed not in result.stdout and local_marker.is_file()
    assert f'Warning: could not remove stale {local_sound}: [Errno 13]' in result.stderr, result.stderr
finally:
    local_sound.chmod(0o755)
assert removed in command(*finalize_live, env=finalize_env) and not local_sound.exists()
assert (packaged_sound / 'index.theme').is_file() and outside_sound.is_file()
assert staged(wallpaper_destination).is_file()
print('PASS: live Meson finalization removes only a marked, link-free local sound theme and warns on removal failure')

for relative in ('stash-browser-host.js', 'lib/browserHost.js', 'lib/browserTheme.js',
                 'browser/stash-sandbox-host.py', 'browser/stashbus.py', 'browser/firefox-theme.js',
                 'browser/manifest.chromium.json', 'browser/manifest.firefox.json'):
    assert (extension / relative).read_bytes() == (source / relative).read_bytes(), relative
firefox_id = 'andromeda-stash@kentallenduke.github.io'
host_name = 'io.github.kentallenduke.andromeda_stash'
host_path = '/usr/libexec/andromeda/andromeda-stash-host'
assert staged(host_path).read_text().splitlines() == [
    '#!/bin/sh', '# Andromeda Stash native messaging host', f'exec gjs -m "{paths["extension"]}/stash-browser-host.js" "$@"']
assert stat.S_IMODE(staged(host_path).stat().st_mode) == 0o755
for directory, allow_key, allow_value in (
    ('/etc/chromium/native-messaging-hosts', 'allowed_origins', f'chrome-extension://{CHROMIUM_ID}/'),
    ('/etc/opt/chrome/native-messaging-hosts', 'allowed_origins', f'chrome-extension://{CHROMIUM_ID}/'),
    ('/etc/opt/edge/native-messaging-hosts', 'allowed_origins', f'chrome-extension://{CHROMIUM_ID}/'),
    (prefix / options['libdir'] / 'mozilla/native-messaging-hosts', 'allowed_extensions', firefox_id),
):
    target = staged(directory) / f'{host_name}.json'
    assert stat.S_IMODE(target.stat().st_mode) == 0o644
    assert json.loads(target.read_text()) == {
        'name': host_name, 'description': 'Andromeda Stash native messaging host',
        'path': host_path, 'type': 'stdio', allow_key: [allow_value],
    }
crx = staged('/usr/share/andromeda/browser') / CRX_NAME
xpi = staged('/usr/share/andromeda/browser') / XPI_NAME
assert not staged('/usr/share/mozilla/extensions').exists(), 'Firefox is installed through policy only'
for name, target in ((CRX_NAME, crx), (XPI_NAME, xpi)):
    original = source / 'browser' / name
    if original.is_file():
        assert target.read_bytes() == original.read_bytes()
        assert stat.S_IMODE(target.stat().st_mode) == 0o644
    else:
        assert not target.exists(), target
for directory in ('chromium', 'microsoft-edge'):
    external = staged(f'/usr/share/{directory}/extensions/{CHROMIUM_ID}.json')
    if crx.exists():
        assert stat.S_IMODE(external.stat().st_mode) == 0o644
        assert json.loads(external.read_text()) == {
            'external_crx': '/usr/share/andromeda/browser/andromeda-stash.crx',
            'external_version': manifest_version(source / 'browser', 'chromium'),
        }
    else:
        assert not external.exists(), external
legacy_chrome = f'/usr/share/google-chrome/extensions/{CHROMIUM_ID}.json'
assert not staged(legacy_chrome).exists()
spec = (source / 'packaging/andromeda.spec').read_text()
assert legacy_chrome not in spec
chrome_policy_path = '/etc/opt/chrome/policies/managed/00-andromeda-stash.json'
chrome_policy = staged(chrome_policy_path)
assert not chrome_policy.with_name('andromeda-stash.json').exists()
assert stat.S_IMODE(chrome_policy.stat().st_mode) == 0o644
assert json.loads(chrome_policy.read_text()) == {'ExtensionSettings': {CHROMIUM_ID: {
    'installation_mode': 'normal_installed',
    'update_url': 'https://kentallenduke.github.io/andromeda/stash/updates.xml',
    'override_update_url': True,
}}}
assert f'%config(noreplace) {chrome_policy_path}' in spec
policy_path = '/etc/firefox/policies/policies.json'
policy = staged(policy_path)
if xpi.exists():
    assert stat.S_IMODE(policy.stat().st_mode) == 0o644
    assert json.loads(policy.read_text()) == {'policies': {'ExtensionSettings': {firefox_id: {
        'installation_mode': 'normal_installed',
        'install_url': f'file:///{xpi.relative_to(stage)}',
    }}}}
    staged_xpi_version = xpi_version(xpi)
else:
    assert not policy.exists()
    staged_xpi_version = None
assert f'%config(noreplace) {policy_path}' in spec
print('PASS: staged Stash hosts, browser manifests, Chrome and Firefox policies, and available signed add-ons'
      + (f' (Firefox XPI {staged_xpi_version})' if staged_xpi_version else ''))

generated_policy = temporary / 'firefox-policy.json'
generated_policy.write_text((source / 'packaging/stash-firefox-policy.json.in').read_text()
                            .replace('@ID@', firefox_id).replace('@XPI@', f'/{xpi.relative_to(stage)}'))
live_policy = temporary / 'live-firefox/policies.json'
install_policy = ('python3', '-I', source / 'packaging/firefox-policy.py', generated_policy, live_policy)
live_env = os.environ.copy()
live_env.pop('DESTDIR', None)
generated_bytes = generated_policy.read_bytes()
result = subprocess.run(install_policy, env=live_env, capture_output=True, text=True, check=True)
assert not result.stderr, result.stderr
assert live_policy.read_bytes() == generated_bytes
assert stat.S_IMODE(live_policy.stat().st_mode) == 0o644

equal_policy = json.dumps(json.loads(generated_bytes)).encode()
assert equal_policy != generated_bytes
live_policy.write_bytes(equal_policy)
os.utime(live_policy, (0, 0))
mtime = live_policy.stat().st_mtime_ns
result = subprocess.run(install_policy, env=live_env, capture_output=True, text=True, check=True)
assert not result.stderr, result.stderr
assert live_policy.read_bytes() == equal_policy
assert live_policy.stat().st_mtime_ns == mtime

foreign_policy = b'{ "policies": { "DisableTelemetry": true } }\n'
live_policy.write_bytes(foreign_policy)
warning = f'Warning: {live_policy} already exists; Firefox will not install Andromeda Stash automatically.\n'
result = subprocess.run(install_policy, env=live_env, capture_output=True, text=True, check=True)
assert result.stderr == warning, result.stderr
assert live_policy.read_bytes() == foreign_policy

live_policy.unlink()
live_policy.symlink_to(generated_policy)
result = subprocess.run(install_policy, env=live_env, capture_output=True, text=True, check=True)
assert result.stderr == warning, result.stderr
assert live_policy.is_symlink() and live_policy.readlink() == generated_policy
assert generated_policy.read_bytes() == generated_bytes

real_parent = temporary / 'real-firefox'
real_parent.mkdir()
linked_parent = temporary / 'linked-firefox'
linked_parent.symlink_to(real_parent, target_is_directory=True)
linked_policy = linked_parent / live_policy.name
result = subprocess.run((*install_policy[:-1], linked_policy), env=live_env, capture_output=True, text=True, check=True)
assert result.stderr.startswith(f'Warning: could not install {linked_policy} ([Errno '), result.stderr
assert result.stderr.endswith('); Firefox will not install Andromeda Stash automatically.\n'), result.stderr
assert linked_parent.is_symlink() and linked_parent.readlink() == real_parent
assert not list(real_parent.iterdir())
print('PASS: live Firefox policy install writes missing policies, preserves existing files and warns on symlinks')

assert paths['greeter-assets'] == '/usr/share/andromeda/greeter', paths
greeter_parent = staged(paths['greeter-assets']).parent
greeter_neighbors = {'browser'} if crx.exists() or xpi.exists() else set()
if wallpaper_template.parent == greeter_parent:
    greeter_neighbors.update({wallpaper_template.name, 'unrelated.txt'})
assert greeter_parent.is_dir() and {child.name for child in greeter_parent.iterdir()} == greeter_neighbors
assert stat.S_IMODE(greeter_parent.stat().st_mode) == 0o755
assert stat.S_IMODE(staged('/var/lib/andromeda').stat().st_mode) == 0o755
users = staged('/var/lib/andromeda/greeter-users')
assert not users.exists(), 'The helper provisions per-user storage when GDM is configured'
# RPM installs overlay the live filesystem after Meson's DESTDIR installation.
# Run its ownership cleanup with system paths expanded into our disposable stage.
marker = extension / '.andromeda-admin-copy'
marker.write_text('previous helper copy')
sound_marker = packaged_sound / '.andromeda-managed'
sound_marker.write_text('previous helper copy')
helper = staged(libexecdir / 'andromeda')
wifi_dir = staged('/usr/libexec/andromeda')
helper_marker = helper / '.andromeda-helper-installed'
helper_marker.write_text('previous helper bundle')
recipe = (source / 'packaging/andromeda.spec').read_text()
assert 'Recommends:     nautilus-python' in recipe.splitlines()
assert 'Requires:       python3-gobject' in recipe.splitlines()
assert 'Requires(postun): firewalld-filesystem' in recipe.splitlines()
rpm_files = recipe.split('\n%files -f browser-files.list\n', 1)[1].splitlines()
assert '%dir %{_datadir}/andromeda' in rpm_files
assert f'%{{_datadir}}/{override_destination.relative_to(datadir)}' in rpm_files
assert f'%dir %{{_datadir}}/{wallpaper_dir}' in rpm_files
assert all(f'%{{_datadir}}/{image}' in rpm_files for image in slides)
assert f'%ghost %attr(0644,root,root) %{{_datadir}}/{slideshow}' in rpm_files
assert f'%{{_datadir}}/andromeda/{slideshow.name}' in rpm_files
assert f'%{{_datadir}}/{picker}' in rpm_files


def scriptlet(name):
    body = recipe.split(f'\n%{name}\n', 1)[1]
    body = re.split(r'\n%(?:preun|postun|files)(?: .*?)?\n', body, maxsplit=1)[0]
    return (body.replace('%{_datadir}', str(staged(datadir))).replace('%{_libexecdir}', str(staged(libexecdir)))
            .replace('%{__python3}', sys.executable))


def record_reloads(body, log):
    reload_command = '/usr/bin/nmcli general reload conf'
    assert reload_command in body and '%firewalld_reload' in body, body
    return (body.replace(reload_command, f'printf "%s\\n" "general reload conf" >> "{log}"')
            .replace('%firewalld_reload', f'printf "%s\\n" "firewalld reload" >> "{log}"'))


def run_scriptlet(body, *arguments, **kwargs):
    assert '%{' not in body, body
    subprocess.run(['bash', '-eu', '-s', '--', *arguments], input=body, text=True, check=True, **kwargs)


browser_file_list = ': > browser-files.list\n' + recipe.split(': > browser-files.list\n', 1)[1].split(
    'tools/connect-licenses.sh --install', 1)[0]
for artifacts in ((), (CRX_NAME,), (XPI_NAME,), (CRX_NAME, XPI_NAME)):
    rpm_stage = temporary / f'rpm-browser-{len(artifacts)}-{CRX_NAME in artifacts}'
    (rpm_stage / 'browser').mkdir(parents=True)
    for name in artifacts:
        (rpm_stage / 'browser' / name).touch()
    run_scriptlet(browser_file_list, cwd=rpm_stage)
    expected = ['%dir /usr/share/andromeda/browser'] if artifacts else []
    if CRX_NAME in artifacts:
        expected.append(f'/usr/share/andromeda/browser/{CRX_NAME}')
        expected.extend(f'/usr/share/{browser}/extensions/{CHROMIUM_ID}.json'
                        for browser in ('chromium', 'microsoft-edge'))
    if XPI_NAME in artifacts:
        expected.extend([f'/usr/share/andromeda/browser/{XPI_NAME}', f'%config(noreplace) {policy_path}'])
    assert (rpm_stage / 'browser-files.list').read_text().splitlines() == expected
print('PASS: RPM file lists cover each combination of signed browser artifacts')


# Keep the migration on the stage and simulate a failing boot refresh.
post = scriptlet('post')
rule = extension.with_name(f'{extension.name}-system') / 'etc/polkit-1/rules.d/49-andromeda-wifi-direct.rules'
rule.parent.mkdir(parents=True)
rule.write_text('legacy unversioned grant\n')
admin_command = f'"{helper}/andromeda-admin" migrate-wifi-direct'
refresh_command = f'"{helper}/andromeda-admin" refresh-boot-animation'
assert f'\n{admin_command}\n{refresh_command} || :\n' in post, post
post = post.replace(admin_command, f'{admin_command} --dest "{extension}" --no-dconf --no-greeter')
post_log = temporary / 'post-calls'
post = post.replace(refresh_command, f'{{ printf "%s\\n" "refresh-boot-animation" >> "{post_log}"; false; }}')
retired_name = 'andromeda-prism-ember.xml'
retired_wallpapers = [wallpaper_template.with_name(retired_name)] + [
    rendered.with_name(name) for name in (retired_name, 'prism-light.jxl', 'prism-dark.jxl', 'ember-light.jxl', 'ember-dark.jxl')]
for path in retired_wallpapers:
    path.touch()
rendered.unlink()
run_scriptlet(record_reloads(post, post_log))
assert len(ET.parse(rendered).getroot()) > 9, 'RPM post renders Outline'
assert not any(path.exists() for path in retired_wallpapers), 'RPM post removes the retired wallpapers and template'
assert not rule.exists()
assert post_log.read_text().splitlines() == ['refresh-boot-animation', 'general reload conf', 'firewalld reload']
runtime = rule.parents[3] / 'run'
assert stat.S_IMODE(runtime.stat().st_mode) == 0o700
assert stat.S_IMODE((runtime / 'andromeda-wifi-direct-cleanup-pending').stat().st_mode) == 0o600
assert not any(path.exists() for path in (marker, sound_marker, helper_marker)), 'RPM adoption must clear helper ownership'
print('PASS: RPM post runs the boot refresh and continues after it fails')

helper_log = temporary / 'preun-calls'
helper_stub = temporary / 'record-admin'
helper_stub.write_text(f'''#!/bin/sh
printf '%s\\n' "$*" >> "{helper_log}"
case "$1" in
    purge) exit "$TEST_PURGE_STATUS" ;;
    remove) exit "$TEST_REMOVE_STATUS" ;;
    *) exit 2 ;;
esac
''')
helper_stub.chmod(0o755)
preun = scriptlet('preun')
assert f'"{helper}/andromeda-admin"' in preun
preun = preun.replace(f'"{helper}/andromeda-admin"', f'"{helper_stub}"')
for count, purge_status, remove_status, calls in (
    ('1', '0', '0', []),
    ('0', '0', '0', ['purge --package-erase']),
    ('0', '1', '0', ['purge --package-erase', 'remove']),
    ('0', '1', '1', ['purge --package-erase', 'remove']),
):
    helper_log.write_text('')
    run_scriptlet(preun, count, env={**os.environ, 'TEST_PURGE_STATUS': purge_status,
                                   'TEST_REMOVE_STATUS': remove_status})
    assert helper_log.read_text().splitlines() == calls

reload_log = temporary / 'postun-reloads'
postun = record_reloads(scriptlet('postun'), reload_log)
run_scriptlet(postun, '1')
assert not reload_log.exists()
run_scriptlet(postun, '0')
assert reload_log.read_text().splitlines() == ['firewalld reload', 'general reload conf']
print('PASS: RPM erase runs helper cleanup and service reloads, upgrades skip both, and helper failure is nonfatal')

malloc_file = Path('org.gnome.Shell@.service.d/50-andromeda-malloc.conf')
malloc_drop_in = staged(Path('/usr/lib/systemd/user') / malloc_file)
malloc_source = source / 'data/systemd/user' / malloc_file
assert malloc_drop_in.read_bytes() == malloc_source.read_bytes()
assert stat.S_IMODE(malloc_drop_in.stat().st_mode) == 0o644
assert f'%dir %{{_userunitdir}}/{malloc_file.parent}' in recipe.splitlines()
assert f'%{{_userunitdir}}/{malloc_file}' in recipe.splitlines()
print('PASS: RPM ships the allocator drop-in')

expected_hash = command('python3', '-I', source / 'helper/treehash.py', source)
installed_hash = command('python3', '-I', source / 'helper/treehash.py', extension)
assert len(expected_hash) == 64 and installed_hash == expected_hash, (expected_hash, installed_hash)
command('python3', '-I', source / 'helper/verify.py', extension)

for relative, directory in tree_entries(source):
    installed = extension / relative
    assert installed.is_dir() if directory else installed.is_file(), relative
    mode = stat.S_IMODE(installed.stat().st_mode)
    expected = 0o755 if directory else 0o644 | ((source / relative).stat().st_mode & 0o111)
    assert mode == expected, (relative, oct(mode), oct(expected))
print('PASS: Meson prunes stale files and keeps the installed sound directory link, both sound copies, and compiled schemas')
print('PASS: Meson/RPM adoption clears helper ownership; extension verifies, schemas, hashes and modes match')

policy = staged(datadir / 'polkit-1/actions/io.github.kentallenduke.Andromeda.policy')
entrypoint = staged(paths['helper'])
assert entrypoint.resolve() == helper / 'andromeda-admin', entrypoint
expected_files = {entrypoint: 0o755, policy: 0o644, helper / 'paths.json': 0o644,
                  extension / 'gdm-helper-path': 0o644, extension / 'paths.json': 0o644,
                  extension / 'build-info.json': 0o644,
                  extension / 'features/deskAi.js': 0o644,
                  extension / 'lib/deskModel.js': 0o644,
                  extension / 'lib/tidyDesks.js': 0o644,
                  staged('/usr/libexec/andromeda/andromeda-update'): 0o755,
                  helper / 'treehash.py': 0o644, helper / 'verify.py': 0o644,
                  helper / 'browser_packages.py': 0o644,
                  helper / 'install-greeter-assets.js': 0o644,
                  helper / 'greeterTheme.js': 0o644,
                  wifi_dir / 'andromeda-wifi-direct': 0o755,
                  wifi_dir / 'andromeda-wifi-direct-access': 0o755,
                  wifi_dir / '49-andromeda-wifi-direct.rules': 0o644,
                  extension / 'schemas/gschemas.compiled': 0o644,
                  extension / 'nautilus/andromeda-quick-share.py': 0o644,
                  extension / 'nautilus/andromeda-stash.py': 0o644,
                  extension / 'nautilus/andromeda-home-screen.py': 0o644}
for file, mode in expected_files.items():
    assert file.is_file() and stat.S_IMODE(file.stat().st_mode) == mode, file
assert not list(extension.glob('nautilus-*.sh')) and not list((extension / 'nautilus').glob('*.sh'))
for directory in stage.rglob('*'):
    if directory.is_dir():
        assert stat.S_IMODE(directory.stat().st_mode) == (0o700 if directory == runtime else 0o755), directory
assert json.loads((helper / 'paths.json').read_text()) == paths
assert json.loads((extension / 'paths.json').read_text()) == paths
assert (extension / 'gdm-helper-path').read_text().strip() == paths['helper']
build_info = json.loads((extension / 'build-info.json').read_text())
assert list(build_info) == ['commit', 'tree', 'date', 'ref', 'origin']
if (source / '.git').exists():
    assert [build_info['commit'], build_info['date']] == command(
        'git', '-C', source, 'log', '-1', '--format=%H%n%cI').splitlines()
    assert build_info['tree'] == command('git', '-C', source, 'rev-parse', 'HEAD^{tree}')
else:
    assert all(value is None for value in build_info.values()), build_info
archive_build_info = temporary / 'archive-build-info.json'
command(sys.executable, '-I', source / 'packaging/build-info.py', temporary / 'without-vendor', archive_build_info)
assert json.loads(archive_build_info.read_text()) == dict.fromkeys(build_info)
actions = ET.parse(policy).getroot()
assert not any(entry.text == paths['helper'] for entry in actions.iter('annotate'))
for verb in ('install', 'configure', 'remove', 'plymouth-enable', 'plymouth-disable', 'firewall-allow', 'purge', 'wifi-direct-install'):
    action = actions.find(f"action/annotate[@key='org.freedesktop.policykit.exec.argv1'][.='{verb}']/..")
    assert action.findtext("annotate[@key='org.freedesktop.policykit.exec.path']") == str(libexecdir / 'andromeda/andromeda-admin')
    assert [entry.text for entry in action.find('defaults')] == ['no', 'no', 'auth_admin']
    assert action.findtext('message').startswith('Authentication is required to ')
setup = actions.find("action[@id='io.github.kentallenduke.Andromeda.setup']")
assert setup.findtext("annotate[@key='org.freedesktop.policykit.exec.path']") == str(libexecdir / 'andromeda/andromeda-admin')
assert setup.findtext("annotate[@key='org.freedesktop.policykit.exec.argv1']") == 'setup'
assert setup.findtext('defaults/allow_active') == 'auth_admin'
assert setup.findtext('message') == 'Authentication is required to set up Andromeda, including the login screen, required apps and Swoop Share Wi-Fi Direct access'
uninstall = actions.find("action[@id='io.github.kentallenduke.Andromeda.uninstall']")
assert uninstall.findtext("annotate[@key='org.freedesktop.policykit.exec.path']") == str(libexecdir / 'andromeda/andromeda-admin')
assert uninstall.findtext("annotate[@key='org.freedesktop.policykit.exec.argv1']") == 'uninstall-session'
assert [entry.text for entry in uninstall.find('defaults')] == ['no', 'no', 'auth_admin']
assert uninstall.findtext('message') == 'Authentication is required to uninstall Andromeda'
update = actions.find("action[@id='io.github.kentallenduke.Andromeda.install-update']")
assert update.findtext("annotate[@key='org.freedesktop.policykit.exec.path']") == str(libexecdir / 'andromeda/andromeda-admin')
assert update.findtext("annotate[@key='org.freedesktop.policykit.exec.argv1']") == 'install-update'
assert [entry.text for entry in update.find('defaults')] == ['auth_admin'] * 3
wifi = actions.find("action[@id='io.github.kentallenduke.Andromeda.wifi-direct']")
assert wifi.findtext('annotate') == '/usr/libexec/andromeda/andromeda-wifi-direct'
if helper != wifi_dir:
    assert not list(helper.glob('*wifi-direct*'))
assert [entry.text for entry in wifi.find('defaults')] == ['no'] * 3
unit_templates = source / 'data/systemd/user'
connect_unit = 'andromeda-connectd.service'
connect_template = (unit_templates / (connect_unit + '.in')).read_text()
connect_lines = connect_template.splitlines()
namespacing_settings = (
    'ReadWritePaths', 'ReadOnlyPaths', 'InaccessiblePaths', 'BindPaths',
    'BindReadOnlyPaths', 'TemporaryFileSystem', 'RootDirectory', 'RootImage', 'MountAPIVFS',
    'NoExecPaths', 'ExecPaths', 'MountImages', 'ExtensionImages', 'ExtensionDirectories', 'MountFlags',
)
for line in connect_lines:
    name = line.split('=', 1)[0].strip()
    # Every Private*/Protect* setting needs a mount or user namespace in a user unit.
    assert name not in namespacing_settings and not name.startswith(('Private', 'Protect')), name
for setting in (
    'NoNewPrivileges=yes',
    'RestrictAddressFamilies=AF_UNIX AF_INET AF_INET6 AF_NETLINK AF_BLUETOOTH',
):
    assert setting in connect_lines, setting
units = {connect_unit: connect_template}
for verb in ('add', 'del'):
    name = f'andromeda-wifi-direct-{verb}.service'
    template = ('[Service]\nType=oneshot\n'
                f'ExecStart=/usr/bin/pkexec "{wifi.findtext("annotate")}" {verb}\n')
    assert (unit_templates / name).read_text() == template
    units[name] = template
    assert f'%{{_userunitdir}}/{name}' in recipe.splitlines()
connectd = staged(libexecdir / 'andromeda-connectd')
installed_drop_in = staged('/etc/NetworkManager/conf.d/50-andromeda-quickshare.conf')
assert installed_drop_in.is_file() == connectd.is_file()
if connectd.is_file():
    assert installed_drop_in.read_bytes() == (source / 'data/NetworkManager' / installed_drop_in.name).read_bytes()
    service = Path('dbus-1/services/org.gnome.Andromeda.Connect.service')
    assert staged(datadir / service).read_text() == (
        source / 'data' / f'{service}.in').read_text().replace('@LIBEXECDIR@', str(libexecdir))
    zone = 'andromeda-quickshare.xml'
    assert staged(prefix / 'lib/firewalld/zones' / zone).read_bytes() == (source / 'data/firewalld' / zone).read_bytes()
if options['connect'] == 'enabled':
    assert connectd.is_file()
if connectd.is_file():
    binary = connectd.read_bytes()
    assert wifi.findtext('annotate').encode() in binary
    installed_unit, = stage.rglob(connect_unit)
    for name, template in units.items():
        unit = installed_unit.with_name(name)
        assert stat.S_IMODE(unit.stat().st_mode) == 0o644, unit
        assert unit.read_text() == template.replace('@LIBEXECDIR@', str(libexecdir)), unit
else:
    assert not any(path.name in units for path in stage.rglob('*.service'))
print('PASS: fixed Wi-Fi Direct user units ship beside the hardened Connect unit')
command('python3', '-I', helper / 'verify.py', extension)
assert 'usage: andromeda-admin' in command(entrypoint, '--help')
print('PASS: policy and isolated helper entry point have correct paths and permissions')

# The packaged greeter installer loads the library from beside itself.
assets = temporary / 'greeter'
assets.mkdir()
installer = helper / 'install-greeter-assets.js'
command('gjs', '-m', installer, temporary / 'no-palette', assets)
assert not list(assets.iterdir())
assert (helper / 'greeterTheme.js').read_bytes() == (source / 'lib/greeterTheme.js').read_bytes()
palette = dict.fromkeys(['primary', 'onPrimary', 'onSurface', 'onSurfaceVariant',
                         'surfaceContainerHigh', 'error'], '#111111')
palette['version'] = 1
assert json.loads(command('gjs', '-m', installer, '--validate', temporary / 'no-extension',
                          input=json.dumps(palette))) == [palette, '']
runtime_path = temporary / 'greeter-path.js'
runtime_path.write_text(f"import {{greeterDirectory}} from {(extension / 'lib/greeterTheme.js').as_uri()!r};\n"
                        "print(greeterDirectory());\n")
assert command('gjs', '-m', runtime_path, env={**os.environ, 'PROBE_SESSION': 'gdm',
               'PROBE_OUT': str(temporary), 'ANDROMEDA_PROBE_GREETER_LIVE_DIR': str(temporary / 'missing-live'),
               'ANDROMEDA_PROBE_GREETER_DIR': paths['greeter-assets']}) == paths['greeter-assets']
print('PASS: packaged greeter asset installer works without system writes')

# Run the installed helper's configuration and asset code against staged paths.
loader = importlib.machinery.SourceFileLoader('packaged_admin', str(helper / 'andromeda-admin'))
spec = importlib.util.spec_from_loader(loader.name, loader)
admin = importlib.util.module_from_spec(spec)
loader.exec_module(admin)
assert admin.PATHS_FILE == helper / 'paths.json'
assert admin.DEST == Path(paths['extension'])
assert admin.GREETER_ASSETS == Path('/usr/share/andromeda/greeter')
assert admin.GREETER_LIVE == Path('/var/lib/andromeda/greeter')
assert admin.GREETER_USERS == Path('/var/lib/andromeda/greeter-users')
assert (extension / 'lib/greeterScheme.js').read_bytes() == (source / 'lib/greeterScheme.js').read_bytes()
schema_inode = (extension / 'schemas/gschemas.compiled').stat().st_ino
extension_inode = extension.stat().st_ino
run_command = admin.run_command
open_directory_path = admin.open_directory_path
prepare_user_directories = admin.prepare_user_directories
updates = []


def run(arguments):
    if arguments == ['dconf', 'update']:
        updates.append(arguments)
    else:
        run_command(arguments)


def status():
    output = io.StringIO()
    with patch('sys.stdout', output):
        assert admin.main(['status', '--json']) == 0
    return json.loads(output.getvalue())


wifi_rule = staged('/etc/polkit-1/rules.d') / admin.WIFI_DIRECT_RULE
browser_files = admin.browser_paths(extension, False)
stage_browser_files = SimpleNamespace(**{
    key: [staged(item) for item in value] if isinstance(value, list) else staged(value)
    for key, value in vars(browser_files).items()
})
read_browser_file = admin.browser_file
with patch.multiple(admin, DEST=extension, DCONF=temporary / 'gdm-dconf',
                    DCONF_LOCKS=temporary / 'locks/90-andromeda',
                    DCONF_PROFILE_PATH=temporary / 'profile/gdm',
                    DCONF_PROFILE_PATHS=(temporary / 'profile/gdm',),
                    GREETER_ASSETS=temporary / 'gdm-assets', GREETER_LIVE=temporary / 'live/greeter',
                    GREETER_USERS=users,
                    prepare_user_directories=lambda path, _: prepare_user_directories(path, True),
                    human_uid_range=lambda: (1000, 60000),
                    GREETER_OPERATION_LOCK=temporary / 'andromeda-greeter.lock',
                    GREETER_MONITORS=temporary / 'live/greeter-monitors', GDM_STATE=temporary / 'gdm-state',
                    WIFI_DIRECT_CLEANUP_PENDING=temporary / 'andromeda-wifi-direct-cleanup-pending',
                    SYSTEM_DATA=staged(datadir), LOCAL_DATA=temporary / 'local/share',
                    LEGACY_DESTS=[], LEGACY_DCONFS=[]), \
        patch.object(admin, 'wifi_direct_rule_path', return_value=wifi_rule), \
        patch.object(admin, 'browser_paths', return_value=stage_browser_files), \
        patch.object(admin, 'browser_file', side_effect=lambda file, _test_mode: read_browser_file(file, True)), \
        patch.object(admin, 'greeter_data_dirs', return_value=[staged(datadir)]), \
        patch.object(admin, 'greeter_operation_lock'), patch.object(admin, 'operation_lock'), \
        patch.object(admin.pwd, 'getpwall', return_value=[SimpleNamespace(pw_uid=1500, pw_gid=1500)]), \
        patch.object(admin, 'open_directory_path',
                     side_effect=lambda path, **kw: open_directory_path(path, test_mode=True,
                                                                       trusted=kw.get('trusted', False))), \
        patch.object(admin, 'plymouth_status', return_value={'available': False, 'active': False}), \
        patch.object(admin, 'wifi_direct_status', return_value={}), \
        patch.object(admin.os, 'chown'), \
        patch.object(admin.os, 'geteuid', return_value=0), \
        patch.dict(os.environ, {'PKEXEC_UID': '', 'SUDO_UID': ''}), \
        patch.object(admin.pwd, 'getpwuid') as caller, patch.object(admin, 'run_command', side_effect=run), \
        patch.object(admin, 'dconf_contents', return_value='test settings'):
    caller.return_value.pw_dir = str(temporary / 'no-home')
    browser_output = io.StringIO()
    with patch('sys.stdout', browser_output):
        assert admin.main(['browser', 'status', '--json']) == 0
    assert json.loads(browser_output.getvalue()) == {
        'installed': crx.is_file(), 'packageOwned': crx.is_file(),
        'version': manifest_version(source / 'browser', 'chromium') if crx.is_file() else None,
    }
    info = status()
    assert info['installed'] and not info['helperOwned'] and info['treeHash'] == expected_hash, info
    assert info['gdmConfigured'] is False, info
    assert not wifi_rule.exists()
    with patch.dict(os.environ, {'PKEXEC_UID': str(os.getuid())}):
        assert admin.main(['setup', '--source', str(extension)]) == 0
    assert not wifi_rule.exists()
    assert admin.main(['install', '--source', str(extension)]) == 0
    assert not wifi_rule.exists()
    wifi_rule.parent.mkdir(parents=True, exist_ok=True)
    rule = (wifi_dir / admin.WIFI_DIRECT_RULE).read_text().replace('@INSTALL_UID@', str(os.getuid()))
    wifi_rule.write_text(rule)
    assert status()['installed'] and status()['gdmConfigured'] and not status()['helperOwned']
    assert admin.GREETER_LIVE.is_dir() and stat.S_IMODE(admin.GREETER_LIVE.stat().st_mode) == 0o755
    assert stat.S_IMODE(users.stat().st_mode) == stat.S_IMODE((users / '1500').stat().st_mode) == 0o755
    assert admin.DCONF_LOCKS.read_text().splitlines() == ['/org/gnome/shell/enabled-extensions',
                                                       '/org/gnome/shell/disable-user-extensions',
                                                       '/org/gnome/shell/disabled-extensions']
    assert admin.main(['remove']) == 0
    assert status()['installed'] and not status()['gdmConfigured'] and not status()['helperOwned']
    assert not admin.DCONF.exists() and not admin.GREETER_ASSETS.exists()
    assert not admin.DCONF_LOCKS.exists()
    assert not admin.GREETER_LIVE.exists()
    assert not users.exists()
    assert wifi_rule.read_text() == rule
    assert (packaged_sound / 'index.theme').is_file() and not (admin.LOCAL_DATA / sound_theme).exists()
assert len(updates) == 2
assert extension.stat().st_ino == extension_inode
assert (extension / 'schemas/gschemas.compiled').stat().st_ino == schema_inode
assert command('python3', '-I', helper / 'treehash.py', extension) == expected_hash
print(f'PASS: prefix {prefix} keeps the runtime greeter path; packaged GDM enable/disable preserve the shared extension')

# Test the real checkout installation against staged system paths. The only host
# operation replaced is the NetworkManager reload (and the second account lookup).
loader = importlib.machinery.SourceFileLoader('checkout_admin', str(source / 'helper/andromeda-admin'))
checkout_admin = importlib.util.module_from_spec(importlib.util.spec_from_loader(loader.name, loader))
loader.exec_module(checkout_admin)
destination = temporary / 'wifi-install'
flags = ['--dest', str(destination), '--no-dconf', '--no-greeter']
bundle, policy, grant, drop_in, _ = checkout_admin.wifi_direct_paths(destination, True)
install = ['wifi-direct-install', *flags]
uid = str(os.getuid())
with patch.dict(os.environ, {'SUDO_UID': uid}), \
        patch.object(checkout_admin, 'reload_wifi_direct') as reload:
    os.environ.pop('PKEXEC_UID', None)
    reload.side_effect = RuntimeError('reload failed')
    try:
        checkout_admin.main([*install, '--grant'])
    except RuntimeError as error:
        assert str(error) == 'reload failed'
    else:
        raise AssertionError('A failed reload must abort the installation')
    assert not any(path.exists() for path in (bundle, policy, grant, drop_in))
    assert reload.call_count == 2
    reload.side_effect = None
    reload.reset_mock()
    assert checkout_admin.main([*install, '--grant']) == 0
    assert drop_in.read_bytes() == (source / 'data/NetworkManager' / drop_in.name).read_bytes()
    assert stat.S_IMODE(drop_in.stat().st_mode) == 0o644
    assert grant.read_text() == (bundle / checkout_admin.WIFI_DIRECT_RULE).read_text().replace('@INSTALL_UID@', uid)
    assert stat.S_IMODE(grant.stat().st_mode) == 0o644
    inodes = [path.stat().st_ino for path in (bundle, policy, grant, drop_in)]
    with patch.object(checkout_admin, 'stage_bundle') as stage_bundle, patch.dict(os.environ, {'PKEXEC_UID': uid}):
        try:
            checkout_admin.main(install)
        except PermissionError as error:
            assert str(error) == checkout_admin.BUNDLE_REPAIR
        else:
            raise AssertionError('A pkexec Wi-Fi Direct install must refuse an existing bundle')
        output = io.StringIO()
        with patch('sys.stdout', output):
            assert checkout_admin.main(['setup', '--wifi-direct', *flags]) == 0
        assert f'FAIL wifi-direct {checkout_admin.BUNDLE_REPAIR}' in output.getvalue()
        stage_bundle.assert_not_called()
    assert checkout_admin.main([*install, '--grant']) == 0
    assert [path.stat().st_ino for path in (bundle, policy, grant, drop_in)] == inodes
    assert reload.call_args_list == [((True,), {}), ((True,), {})]
    with patch.dict(os.environ, {'SUDO_UID': '1001' if uid != '1001' else '1002'}), \
            patch.object(checkout_admin.pwd, 'getpwuid'):
        try:
            checkout_admin.main([*install, '--grant'])
        except ValueError as error:
            assert 'must revoke' in str(error)
        else:
            raise AssertionError('An existing grant cannot be reassigned')
    assert grant.stat().st_ino == inodes[2]
    rejected = subprocess.run([str(bundle / 'andromeda-admin'), *install, '--grant'],
                              env={**os.environ, 'PKEXEC_UID': uid}, capture_output=True, text=True)
    assert rejected.returncode == 2 and 'Quick Share permission prompt' in rejected.stderr
    with patch.object(checkout_admin, 'HELPER', bundle / 'andromeda-admin'), \
            patch.dict(os.environ, {'PKEXEC_UID': uid}):
        assert checkout_admin.main(['setup', '--wifi-direct', *flags]) == 0
    status = json.loads(command(source / 'helper/andromeda-admin', 'status', '--json', *flags))['wifiDirect']
    assert status['helperVersion'] == 7 and status['dropIn'] and status['granted']
    assert checkout_admin.main(['remove', *flags]) == 0 and drop_in.is_file()
    assert checkout_admin.main(['uninstall', *flags]) == 0 and not drop_in.exists()
    assert reload.call_count == 5

    fresh = temporary / 'wifi-setup-failure'
    fresh_flags = ['--dest', str(fresh), '--no-dconf', '--no-greeter']
    output = io.StringIO()
    with patch('sys.stdout', output), patch.dict(os.environ, {'PKEXEC_UID': uid}), \
            patch.object(checkout_admin, 'plymouth_enable', side_effect=RuntimeError('test Plymouth failure')):
        assert checkout_admin.main(['setup', '--wifi-direct', '--plymouth', *fresh_flags]) == 0
    assert output.getvalue().splitlines() == ['STEP wifi-direct', 'OK wifi-direct',
                                             'STEP plymouth', 'FAIL plymouth test Plymouth failure']
    fresh_bundle, fresh_policy, fresh_grant, fresh_drop_in, fresh_pending = checkout_admin.wifi_direct_paths(fresh, True)
    assert all(path.exists() for path in (fresh_bundle, fresh_policy, fresh_drop_in))
    assert fresh_grant.read_text() == (fresh_bundle / checkout_admin.WIFI_DIRECT_RULE).read_text().replace('@INSTALL_UID@', uid)
    assert not fresh_pending.exists()

    current = (bundle / checkout_admin.WIFI_DIRECT_RULE).read_text()
    legacy = current.splitlines(keepends=True)[1] + current[current.index('    if (action.id !=='):]
    another_uid = '1001' if uid != '1001' else '1002'
    install_setup = ['setup', '--wifi-direct', *flags]
    for template in (current, legacy):
        other_grant = template.replace('@INSTALL_UID@', another_uid)
        grant.write_text(other_grant)
        output = io.StringIO()
        with patch('sys.stdout', output), patch.object(checkout_admin, 'HELPER', bundle / 'andromeda-admin'), \
                patch.dict(os.environ, {'PKEXEC_UID': uid}):
            assert checkout_admin.main(install_setup) == 0
        assert output.getvalue().splitlines() == ['STEP wifi-direct',
                                                'WARN wifi-direct Quick Share fast transfers need permission: allow them in Settings']
        assert grant.read_text() == other_grant and drop_in.is_file() and bundle.is_dir() and policy.is_file()

    grant.write_text(legacy.replace('@INSTALL_UID@', uid))
    run = subprocess.run

    def legacy_cleanup(argv, **kwargs):
        if argv == [str(bundle / checkout_admin.WIFI_DIRECT_HELPER), 'del']:
            return SimpleNamespace(returncode=0)
        return run(argv, **kwargs)

    with patch.dict(os.environ, {'PKEXEC_UID': uid}), patch.object(subprocess, 'run', side_effect=legacy_cleanup) as commands, \
            patch.object(checkout_admin, 'HELPER', bundle / 'andromeda-admin'):
        assert checkout_admin.main(install_setup) == 0
        assert any(call.args[0][-1] == 'del' for call in commands.call_args_list)
    assert grant.read_text() == current.replace('@INSTALL_UID@', uid)

    access = bundle / checkout_admin.WIFI_DIRECT_ACCESS
    with patch.dict(os.environ, {'SUDO_UID': uid}), patch.object(checkout_admin, 'HELPER', bundle / 'andromeda-admin'):
        os.environ.pop('PKEXEC_UID', None)
        for old_access in ('', f'def requesting_uid(): return {uid}\n'):
            access.write_text(old_access)
            try:
                checkout_admin.main([*install, '--grant'])
            except ValueError as error:
                assert str(error) == checkout_admin.WIFI_DIRECT_REPAIR
            else:
                raise AssertionError('Missing access exports must produce the normal repair error')
            output = io.StringIO()
            with patch('sys.stdout', output):
                assert checkout_admin.main(install_setup) == 0
            assert f'FAIL wifi-direct {checkout_admin.WIFI_DIRECT_REPAIR}' in output.getvalue()

    with patch.object(checkout_admin.os, 'statvfs', return_value=SimpleNamespace(f_flag=os.ST_RDONLY)):
        assert not checkout_admin.wifi_direct_bundle_installable()
    with patch.object(checkout_admin.Path, 'exists', return_value=True), \
            patch.object(checkout_admin.os, 'statvfs', return_value=SimpleNamespace(f_flag=0)):
        assert not checkout_admin.wifi_direct_bundle_installable()

    target = temporary / 'untrusted-drop-in-target'
    target.write_text('leave in place')
    locks = []
    flock = checkout_admin.fcntl.flock

    def record_lock(descriptor, operation):
        locks.append(Path(os.readlink(f'/proc/self/fd/{descriptor}')))
        return flock(descriptor, operation)

    with patch.object(checkout_admin.fcntl, 'flock', side_effect=record_lock):
        assert checkout_admin.main(install) == 0
        assert locks == [bundle.parent, grant.parent]
        for action in ('uninstall', 'purge'):
            if action == 'purge':
                drop_in.unlink()
                drop_in.symlink_to(target)
            else:
                drop_in.chmod(0o666)
            locks.clear()
            destination.mkdir(exist_ok=True)
            (destination / checkout_admin.COPY_MARKER).touch()
            output = io.StringIO()
            with patch('sys.stderr', output), patch.object(checkout_admin, 'plymouth_purge'):
                reload.reset_mock()
                assert checkout_admin.main([action, *flags]) == 0
                reload.assert_not_called()
            assert 'Warning: leaving NetworkManager drop-in in place' in output.getvalue()
            assert drop_in.exists() and not destination.exists() and target.read_text() == 'leave in place'
            # Purge also holds the Plymouth lock on the tmpfiles directory's parent (spec 07 Rev 47).
            plymouth_lock = [destination.parent] if action == 'purge' else []
            assert locks == [destination.with_name(f'{destination.name}-install.lock'), *plymouth_lock,
                             destination.with_name(f'{destination.name}-greeter.lock'), bundle.parent, grant.parent], locks
print('PASS: Wi-Fi Direct stages the drop-in and the caller-only grant, rolls back a failed reload, and repeats safely')

if connectd.is_file():
    runtime = temporary / 'package-bus'
    runtime.mkdir(mode=0o700)
    subprocess.run(['dbus-run-session', '--', sys.executable, source / 'tools/package-wifi-direct-test.py',
                    connectd, temporary], env={**os.environ, 'XDG_RUNTIME_DIR': str(runtime)}, check=True)

# Ninja uninstalls the paths from the last install, so verify they are all staged first.
install_log = (build / 'meson-logs/install-log.txt').read_text().splitlines()
recorded = {Path(line.strip()) for line in install_log if line.strip() and not line.startswith('#')}
outside_stage = sorted(str(path) for path in recorded if not path.is_relative_to(stage) or '..' in path.parts)
assert not outside_stage, outside_stage
wallpaper_and_override = {staged(datadir / file) for file in wallpaper_files} | {
    override, wallpaper_template, wallpaper_calendar, wallpaper_unit, wallpaper_wants}
assert wallpaper_and_override <= recorded, wallpaper_and_override - recorded
command('ninja', '-C', build, 'uninstall')
assert all(not file.exists() and not file.is_symlink() for file in wallpaper_and_override), wallpaper_and_override
assert rendered.is_file(), 'Ninja leaves the generated calendar'
assert staged(datadir / picker.parent / 'unrelated.xml').is_file()
print('PASS: Ninja uninstall removes the staged wallpaper files and override'
      + (f' (Firefox XPI {staged_xpi_version})' if staged_xpi_version else ''))
PY
echo 'All package tests passed (no system writes).'

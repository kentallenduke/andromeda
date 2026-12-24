project('andromeda', version: '1', meson_version: '>= 1.3.0',
  license: 'GPL-3.0-only')

if get_option('prefix') != '/usr'
  error('Andromeda installs into /usr only; configure with --prefix=/usr')
endif

fs = import('fs')
connect_option = get_option('connect')
if not connect_option.disabled()
  cargo = find_program('cargo', required: connect_option.enabled())
  have_vendor = fs.is_dir('connect/vendor')
  if not have_vendor and connect_option.enabled()
    error('Andromeda Connect needs its vendored crates. Run tools/vendor-connect.sh first (it needs a network connection and cargo), or configure with -Dconnect=disabled to build without Swoop Share and Phone Link.')
  endif
endif

if not find_program('gdm', '/usr/sbin/gdm', required: false).found()
  warning('GDM is not installed. Andromeda needs GDM as the login manager and turns itself off without it.')
endif

python = find_program('python3')
glib_compile_schemas = find_program('glib-compile-schemas')
datadir = get_option('prefix') / get_option('datadir')
libexecdir = get_option('prefix') / get_option('libexecdir')
extension_dir = datadir / 'gnome-shell/extensions/andromeda@kent'
helper_dir = libexecdir / 'andromeda'
wifi_direct_dir = '/usr/libexec/andromeda'

foreach runtime_file : ['andromeda-rambler.py', 'rambler_cleanup.py', 'andromeda_pip.py', 'data/rambler-requirements.txt',
                        'andromeda-voice.py', 'data/voice-requirements.txt', 'lib/translationVoice.js',
                        'andromeda-model-server.py', 'data/model-server.json', 'lib/modelServer.js',
                        'magic-pointer-local.js', 'local-answer/answer.js', 'local-answer/view.js',
                        'local-answer/style.js', 'local-answer/inputPrivacy.js',
                        'screen-saver-film.js', 'data/screen-saver/scenes.json']
  if not fs.is_file(runtime_file)
    error('Missing runtime file: ' + runtime_file)
  endif
endforeach

# Use the helper's traversal and exclusions, including symlink checks, verbatim.
manifest = run_command(python, '-I', files('packaging/extension-files.py'),
  meson.project_source_root(), check: true).stdout().strip().split('\n')
foreach entry : manifest
  fields = entry.split('\t')
  if fields[0] == 'directory'
    install_emptydir(extension_dir / fields[1], install_mode: 'rwxr-xr-x')
  else
    install_data(fields[1], install_dir: extension_dir / fs.parent(fields[1]),
      install_mode: fields[0], follow_symlinks: true)
    if fields[2] == 'sound'
      install_data(fields[1], install_dir: datadir / fs.parent(fields[1]),
        install_mode: fields[0], follow_symlinks: true)
    endif
  endif
endforeach
custom_target('build-info', output: 'build-info.json',
  command: [python, '-I', files('packaging/build-info.py'), meson.project_source_root(), '@OUTPUT@'],
  build_always_stale: true, build_by_default: true,
  install: true, install_dir: extension_dir, install_mode: 'rw-r--r--')

wallpaper_dir = datadir / 'backgrounds/andromeda'
wallpaper = 'andromeda-outline.xml'
wallpaper_xml = wallpaper_dir / wallpaper
wallpaper_template = datadir / 'andromeda' / wallpaper
wallpaper_calendar = helper_dir / 'wallpaper-calendar.py'
install_data(
  'data/backgrounds/andromeda/andromeda-outline-day.jxl',
  'data/backgrounds/andromeda/prism-beta-outline-light.jxl',
  'data/backgrounds/andromeda/prism-beta-outline-dark.jxl',
  'data/backgrounds/andromeda/ember-beta-outline-light.jxl',
  'data/backgrounds/andromeda/ember-beta-outline-dark.jxl',
  install_dir: wallpaper_dir, install_mode: 'rw-r--r--')
configure_file(input: 'data/backgrounds/andromeda' / wallpaper,
  output: wallpaper, copy: true,
  install_dir: datadir / 'andromeda', install_mode: 'rw-r--r--')
install_data('packaging/wallpaper-calendar.py',
  install_dir: helper_dir, install_mode: 'rw-r--r--')
meson.add_install_script(python, '-I', files('packaging/wallpaper-calendar.py'),
  wallpaper_template, wallpaper_xml, '--meson-install')

systemd = dependency('systemd', required: false)
systemd_system_dir = '/usr/lib/systemd/system'
systemd_user_dir = get_option('prefix') / 'lib/systemd/user'
if systemd.found()
  systemd_system_dir = systemd.get_variable(pkgconfig: 'systemdsystemunitdir',
    default_value: systemd_system_dir)
  systemd_user_dir = systemd.get_variable(pkgconfig: 'systemduserunitdir',
    default_value: systemd_user_dir)
endif
configure_file(input: 'data/systemd/andromeda-wallpaper.service.in',
  output: 'andromeda-wallpaper.service',
  configuration: {'HELPER': wallpaper_calendar, 'TEMPLATE': wallpaper_template, 'WALLPAPER_DIR': wallpaper_dir,
    'WALLPAPER': wallpaper_xml},
  install_dir: systemd_system_dir, install_mode: 'rw-r--r--')
install_symlink('andromeda-wallpaper.service', pointing_to: '../andromeda-wallpaper.service',
  install_dir: systemd_system_dir / 'graphical.target.wants')

allocator_drop_in = []
if get_option('system-malloc-drop-in')
  meson.add_install_script(python, '-I', files('packaging/install-malloc-drop-in.py'))
  allocator_drop_in = ['/usr/lib/systemd/user/org.gnome.Shell@.service.d/50-andromeda-malloc.conf']
endif

install_data('data/gnome-background-properties/andromeda.xml',
  install_dir: datadir / 'gnome-background-properties', install_mode: 'rw-r--r--')
meson.add_install_script(python, '-I', files('packaging/compile-schemas.py'),
  glib_compile_schemas, extension_dir, datadir / 'sounds/andromeda-os', wallpaper_xml)

system_schemas_dir = datadir / 'glib-2.0/schemas'
install_data('data/glib-2.0/20_andromeda.gschema.override',
  install_dir: system_schemas_dir, install_mode: 'rw-r--r--')
# glib2's file triggers compile system schemas when RPM installs or erases the override.
meson.add_install_script('sh', '-c', '''
  "$1" "$2" || echo "Warning: could not compile system GSettings schemas in $2." >&2
''', 'compile-system-schemas', glib_compile_schemas, system_schemas_dir, skip_if_destdir: true)

paths = configuration_data()
paths.set('ADMIN_HELPER', libexecdir / 'andromeda-admin')
paths.set('EXTENSION_DIR', extension_dir)
# lib/greeterTheme.js reads this fixed system path, regardless of the install
# prefix. The helper creates the assets only when GDM is configured.
paths.set('GREETER_ASSETS_DIR', '/usr/share/andromeda/greeter')
install_emptydir('/usr/share/andromeda', install_mode: 'rwxr-xr-x')
install_emptydir('/var/lib/andromeda', install_mode: 'rwxr-xr-x')
configure_file(input: 'packaging/gdm-helper-path.in', output: 'gdm-helper-path',
  configuration: paths, install_dir: extension_dir, install_mode: 'rw-r--r--')
paths_file = configure_file(input: 'packaging/paths.json.in', output: 'paths.json',
  configuration: paths)
install_data(paths_file, install_dir: extension_dir, install_mode: 'rw-r--r--')
install_data(paths_file, install_dir: helper_dir, install_mode: 'rw-r--r--')
configure_file(input: 'helper/io.github.kentallenduke.Andromeda.policy',
  output: 'io.github.kentallenduke.Andromeda.policy',
  command: [python, '-I', files('packaging/policy.py'), '@INPUT@', '@OUTPUT@',
    libexecdir / 'andromeda-admin'],
  install_dir: datadir / 'polkit-1/actions', install_mode: 'rw-r--r--')

udev = dependency('udev', required: false)
udev_rulesdir = '/usr/lib/udev/rules.d'
if udev.found()
  udev_rulesdir = udev.get_variable(pkgconfig: 'udevdir', default_value: '/usr/lib/udev') / 'rules.d'
endif
install_data('data/70-andromeda-logitech-bolt.rules',
  install_dir: udev_rulesdir, install_mode: 'rw-r--r--')

# Browser native messaging and external extension discovery use fixed Linux paths.
stash_host_name = 'io.github.kentallenduke.andromeda_stash.json'
stash_chromium_id = 'capgaddkbamplhgooopknikmbilgjdgd'
stash_firefox_id = 'andromeda-stash@kentallenduke.github.io'
shared_install_sources = []
configure_file(input: 'packaging/stash-host.in', output: 'andromeda-stash-host',
  configuration: paths, install_dir: '/usr/libexec/andromeda', install_mode: 'rwxr-xr-x')
chromium_host = configure_file(input: 'packaging/stash-host.json.in', output: 'stash-chromium-host.json',
  configuration: {'ALLOW_KEY': 'allowed_origins', 'ALLOW_VALUE': 'chrome-extension://' + stash_chromium_id + '/'})
foreach dir : ['/etc/chromium/native-messaging-hosts', '/etc/opt/chrome/native-messaging-hosts',
               '/etc/opt/edge/native-messaging-hosts']
  install_data(chromium_host, rename: stash_host_name, install_dir: dir, install_mode: 'rw-r--r--')
  shared_install_sources += [dir / stash_host_name]
endforeach
firefox_host = configure_file(input: 'packaging/stash-host.json.in', output: 'stash-firefox-host.json',
  configuration: {'ALLOW_KEY': 'allowed_extensions', 'ALLOW_VALUE': stash_firefox_id})
install_data(firefox_host, rename: stash_host_name,
  install_dir: get_option('prefix') / get_option('libdir') / 'mozilla/native-messaging-hosts',
  install_mode: 'rw-r--r--')
run_command(python, '-I', files('tools/check-browser-packages.py'), check: true)
if fs.is_file('browser/andromeda-stash.crx')
  chrome_version = run_command(python, '-I', '-c',
    'import json, sys; print(json.load(open(sys.argv[1]))["version"])',
    files('browser/manifest.chromium.json'), check: true).stdout().strip()
  external = configure_file(input: 'packaging/stash-external.json.in', output: stash_chromium_id + '.json',
    configuration: {'VERSION': chrome_version})
  install_data('browser/andromeda-stash.crx', install_dir: '/usr/share/andromeda/browser', install_mode: 'rw-r--r--')
  foreach dir : ['/usr/share/chromium/extensions', '/usr/share/microsoft-edge/extensions']
    install_data(external, install_dir: dir, install_mode: 'rw-r--r--')
    shared_install_sources += [dir / (stash_chromium_id + '.json')]
  endforeach
endif
configure_file(input: 'packaging/stash-chrome-policy.json.in', output: '00-andromeda-stash.json',
  configuration: {'ID': stash_chromium_id},
  install_dir: '/etc/opt/chrome/policies/managed', install_mode: 'rw-r--r--')
firefox_policy_source = ['']
if fs.is_file('browser/andromeda-stash.xpi')
  install_data('browser/andromeda-stash.xpi', install_dir: '/usr/share/andromeda/browser', install_mode: 'rw-r--r--')
  firefox_policy = configure_file(input: 'packaging/stash-firefox-policy.json.in', output: 'policies.json',
    configuration: {'ID': stash_firefox_id, 'XPI': '/usr/share/andromeda/browser/andromeda-stash.xpi'})
  meson.add_install_script(python, '-I', files('packaging/firefox-policy.py'),
    firefox_policy, '/etc/firefox/policies/policies.json', '--destdir-only')
  firefox_policy_source = [firefox_policy]
endif


install_data('helper/andromeda-admin', install_dir: helper_dir,
  install_mode: 'rwxr-xr-x')
install_data('helper/andromeda-update', install_dir: '/usr/libexec/andromeda',
  install_mode: 'rwxr-xr-x')
install_data('helper/andromeda-wifi-direct', 'helper/andromeda-wifi-direct-access',
  install_dir: wifi_direct_dir, install_mode: 'rwxr-xr-x')
install_data('helper/49-andromeda-wifi-direct.rules', install_dir: wifi_direct_dir,
  install_mode: 'rw-r--r--')
install_data('helper/treehash.py', 'helper/verify.py', 'helper/browser_packages.py',
  'tools/install-greeter-assets.js', 'lib/greeterTheme.js',
  install_dir: helper_dir, install_mode: 'rw-r--r--')
install_symlink('andromeda-admin', install_dir: libexecdir,
  pointing_to: 'andromeda/andromeda-admin')
meson.add_install_script(python, '-I', libexecdir / 'andromeda-admin', 'migrate-wifi-direct',
  skip_if_destdir: true)
meson.add_install_script(python, '-I', libexecdir / 'andromeda-admin', 'refresh-login',
  skip_if_destdir: true)
meson.add_install_script(python, '-I', libexecdir / 'andromeda-admin', 'refresh-boot-animation',
  skip_if_destdir: true)

if not connect_option.disabled()
  if cargo.found() and have_vendor
    # Cargo discovers .cargo/config.toml relative to cwd, even with --manifest-path.
    # The wrapper also copies the binary to the declared Meson target output.
    custom_target('andromeda-connectd',
      output: 'andromeda-connectd',
      command: [python, files('tools/build-connect.py'), cargo,
        meson.project_source_root() / 'connect', meson.current_build_dir(), '@OUTPUT@'],
      build_always_stale: true,
      build_by_default: true,
      install: true, install_dir: libexecdir, install_mode: 'rwxr-xr-x')
    connect_paths = configuration_data()
    connect_paths.set('LIBEXECDIR', libexecdir)
    configure_file(input: 'data/dbus-1/services/org.gnome.Andromeda.Connect.service.in',
      output: 'org.gnome.Andromeda.Connect.service', configuration: connect_paths,
      install_dir: datadir / 'dbus-1/services')
    configure_file(input: 'data/systemd/user/andromeda-connectd.service.in',
      output: 'andromeda-connectd.service', configuration: connect_paths,
      install_dir: systemd_user_dir, install_mode: 'rw-r--r--')
    install_data('data/systemd/user/andromeda-wifi-direct-add.service',
      'data/systemd/user/andromeda-wifi-direct-del.service',
      install_dir: systemd_user_dir, install_mode: 'rw-r--r--')
    install_data('data/firewalld/andromeda-quickshare.xml',
      install_dir: get_option('prefix') / 'lib' / 'firewalld' / 'zones')
    install_data('data/NetworkManager/50-andromeda-quickshare.conf',
      install_dir: '/etc/NetworkManager/conf.d', install_mode: 'rw-r--r--')
    meson.add_install_script('sh', '-c', '''
      if command -v firewall-cmd >/dev/null 2>&1 && firewall-cmd --state >/dev/null 2>&1; then
        firewall-cmd --reload >/dev/null 2>&1 ||
          echo 'Warning: could not reload the Swoop Share firewall zone.' >&2
      fi
    ''', skip_if_destdir: true)
  else
    warning('Skipping Andromeda Connect: cargo or connect/vendor is missing (connect=auto). Swoop Share, Phone Link and Wi-Fi Direct will be unavailable.')
  endif
endif

cursors_option = get_option('cursors')
installed_cursors = []
if not cursors_option.disabled()
  cursor_manifest = files('cursors/cursors.json')
  cursor_sources = run_command(python, '-I', '-c', '''
import cairo, gi, numpy, PIL
from pathlib import Path
import sys

gi.require_version('Rsvg', '2.0')
gi.require_foreign('cairo')
from gi.repository import Rsvg

svg_dir = Path(sys.argv[1]).with_name('svg')
print('\n'.join(str(path) for path in sorted(svg_dir.glob('*.svg'))))
''', cursor_manifest, check: false)
  if cursor_sources.returncode() == 0
    cursor_builder = files('cursors/build.py')
    cursor_theme = custom_target('andromeda-cursors',
      input: [cursor_manifest, files(cursor_sources.stdout().strip().split('\n'))],
      output: 'Andromeda',
      command: [python, '-I', cursor_builder, '--out', '@OUTPUT@'],
      build_by_default: true)
    meson.add_install_script(python, '-I', files('packaging/install-cursors.py'),
      cursor_theme, datadir / 'icons/Andromeda')
    installed_cursors = ['--tree', datadir / 'icons/Andromeda']
  else
    cursor_error = 'The Andromeda cursor theme needs python3-cairo python3-gobject librsvg2 python3-numpy python3-pillow.'
    if cursors_option.enabled()
      error(cursor_error)
    endif
    warning('Skipping the cursor theme. ' + cursor_error)
  endif
endif

# Run last, after the generated files have been installed.
meson.add_install_script(python, '-I', files('packaging/install-manifest.py'),
  helper_dir, '--tree', extension_dir, '--tree', datadir / 'sounds/andromeda-os',
  installed_cursors, shared_install_sources,
  wallpaper_xml, allocator_drop_in, '--firefox-source', firefox_policy_source,
  '--retired', extension_dir / 'lib/promotionPreferences.js',
  '--retired', '/usr/libexec/andromeda/promote.sh',
  '--retired', '/usr/libexec/andromeda/promote.py',
  '--retired', '/usr/libexec/andromeda/release-notes.py',
  '--retired', '/usr/libexec/andromeda/promotion-notify.js',
  '--retired', datadir / 'applications/org.gnome.Andromeda.Promotion.desktop',
  '--retired', datadir / 'dbus-1/services/org.gnome.Andromeda.Promotion.service',
  '--retired', systemd_user_dir / 'andromeda-promote.service',
  '--retired', systemd_user_dir / 'andromeda-promote.timer',
  skip_if_destdir: true)

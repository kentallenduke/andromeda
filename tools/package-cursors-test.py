"""Check cursor theme installation and build output in a temporary directory."""

import os
from pathlib import Path
import runpy
import stat
import subprocess
import sys
import tempfile
from unittest.mock import MagicMock, patch


ROOT = Path(__file__).resolve().parents[1]


def main(temporary):
    installer = ROOT / 'packaging/install-cursors.py'
    source = temporary / 'source'
    cursors = source / 'cursors'
    cursors.mkdir(parents=True)
    (source / 'index.theme').write_text('theme')
    (cursors / 'arrow').write_bytes(b'cursor')
    alias = cursors / 'alias'
    alias.symlink_to('arrow')

    stage = temporary / 'stage'
    theme = '/usr/share/icons/Andromeda'
    destination = stage / theme.lstrip('/')

    def install():
        return subprocess.run([sys.executable, '-I', installer, source, theme],
                              env={**os.environ, 'DESTDIR': str(stage)}, capture_output=True, text=True)

    def reject(message):
        result = install()
        assert result.returncode != 0 and message in result.stderr, result

    outside = temporary / 'outside'
    outside.mkdir(mode=0o700)
    marker = outside / 'arrow'
    marker.write_bytes(b'untouched')
    for link, target in [(destination, outside), (destination / 'cursors', outside),
                         (destination / 'cursors/arrow', outside / 'missing')]:
        link.parent.mkdir(parents=True, exist_ok=True)
        link.symlink_to(target)
        reject('destination is a symlink')
        assert link.readlink() == target
        assert not (destination / 'index.theme').exists()
        assert not (destination / 'cursors/alias').is_symlink()
        assert list(outside.iterdir()) == [marker] and marker.read_bytes() == b'untouched'
        assert stat.S_IMODE(outside.stat().st_mode) == 0o700
        link.unlink()

    alias.unlink()
    escape = cursors / 'escape'
    escape.symlink_to(outside)
    for target, message in [(marker, 'must be relative'), ('../index.theme', 'must be relative'),
                            ('escape/arrow', 'must resolve inside')]:
        alias.symlink_to(target)
        reject(message)
        assert not (destination / 'index.theme').exists()
        assert not list((destination / 'cursors').iterdir())
        alias.unlink()
    escape.unlink()

    alias.symlink_to('arrow')
    installed = destination / 'cursors'
    for _ in range(2):
        result = install()
        assert result.returncode == 0, result
        assert (installed / 'alias').readlink() == Path('arrow')
        assert (installed / 'alias').read_bytes() == b'cursor'
    for path, mode in [(destination, 0o755), (installed, 0o755), (installed / 'arrow', 0o644)]:
        assert stat.S_IMODE(path.stat().st_mode) == mode, path


def check_build_output(temporary):
    unrelated = temporary / 'unrelated'
    unrelated.mkdir()
    marker = unrelated / 'keep'
    marker.write_text('untouched')
    builder = str(ROOT / 'cursors/build.py')
    modules = dict.fromkeys(('cairo', 'gi', 'gi.repository', 'numpy', 'PIL'), MagicMock())
    with patch.dict(sys.modules, modules), patch.object(sys, 'argv', [builder, '--out', str(unrelated)]):
        try:
            runpy.run_path(builder, run_name='__main__')
        except SystemExit as error:
            assert 'Refusing to replace output directory' in str(error), error
        else:
            raise AssertionError('builder accepted an unrelated output directory')
    assert list(unrelated.iterdir()) == [marker] and marker.read_text() == 'untouched'


with tempfile.TemporaryDirectory(prefix='andromeda-cursors-test.') as temporary:
    main(Path(temporary))
    check_build_output(Path(temporary))
print('PASS: cursor reinstall keeps relative aliases and modes, install rejects unsafe paths, '
      'and build preserves unrelated directories')

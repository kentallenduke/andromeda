"""Finalize the package-owned extension tree, including DESTDIR."""

import os
from pathlib import Path
import subprocess
import sys

compiler, extension, sound_theme = sys.argv[1:]
destdir = os.environ.get('DESTDIR', '')
installed = Path(destdir + extension)
destination = installed / 'schemas'
subprocess.run([compiler, '--strict', str(destination)], check=True)
(destination / 'gschemas.compiled').chmod(0o644)
# A direct Meson install may replace an earlier helper-created copy.
(installed / '.andromeda-admin-copy').unlink(missing_ok=True)
(Path(destdir + sound_theme) / '.andromeda-managed').unlink(missing_ok=True)

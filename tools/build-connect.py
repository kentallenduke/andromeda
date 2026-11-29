"""Meson's offline Cargo driver. All generated files stay in the build directory."""
import os
from pathlib import Path
import shutil
import subprocess
import sys

cargo, source, build, output = sys.argv[1:]
source, build = Path(source).resolve(), Path(build).resolve()
env = os.environ.copy()
env['CARGO_HOME'] = str(build / 'cargo-home')
env['CARGO_TARGET_DIR'] = str(build / 'cargo-target')
subprocess.run([cargo, 'build', '--release', '--offline', '--locked',
                '--manifest-path', str(source / 'Cargo.toml')],
               cwd=source, env=env, check=True)
shutil.copy2(build / 'cargo-target/release/andromeda-connectd', output)

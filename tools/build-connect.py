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
# Panic messages and debug info name source files. Keep the builder's home folder out of them.
env['CARGO_ENCODED_RUSTFLAGS'] = '\x1f'.join([*env.get('RUSTFLAGS', '').split(),
                                              f'--remap-path-prefix={source}=connect', f'--remap-path-prefix={build}=build'])
subprocess.run([cargo, 'build', '--release', '--offline', '--locked',
                '--manifest-path', str(source / 'Cargo.toml')],
               cwd=source, env=env, check=True)
shutil.copy2(build / 'cargo-target/release/andromeda-connectd', output)

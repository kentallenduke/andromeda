"""Print the helper's copied files and normalized modes for Meson."""

from pathlib import Path
import stat
import sys

sys.dont_write_bytecode = True
source = Path(sys.argv[1])
sys.path.insert(0, str(source / 'helper'))
from treehash import tree_entries

for relative, directory in tree_entries(source):
    mode = 'directory' if directory else stat.filemode(0o644 | ((source / relative).stat().st_mode & 0o111))[1:]
    # tree_entries includes every regular file, including sound mute markers.
    shared_sound = relative.is_relative_to('sounds/andromeda-os')
    print(f'{mode}\t{relative.as_posix()}\t{"sound" if shared_sound else "extension"}')

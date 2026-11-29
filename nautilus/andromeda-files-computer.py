# Andromeda managed: andromeda-files-computer.py
from pathlib import Path
import sys

try:
    from gi.repository import GLib

    extension_directory = Path('gnome-shell/extensions/andromeda@kent/nautilus')
    directories = (Path(__file__).resolve().parent, *(
        Path(data) / extension_directory for data in (GLib.get_user_data_dir(), *GLib.get_system_data_dirs())
    ))
    for directory in directories:
        if (directory / 'files_computer/__init__.py').is_file():
            sys.path.insert(0, str(directory))
            break
    else:
        raise ImportError('Andromeda extension directory not found')

    sys.dont_write_bytecode = True
    from files_computer import AndromedaFilesComputer, AndromedaFolderSizes
    from files_computer.loader import loader

    loader.watch(str(Path(__file__).absolute()))
except Exception as error:
    print(f"Andromeda Files: {' '.join(str(error).splitlines())}", file=sys.stderr)

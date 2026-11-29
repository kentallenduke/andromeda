import os
from pathlib import Path
import stat

from gi.repository import Gio, GLib


def is_apps_location(location, apps_file):
    return location is not None and apps_file is not None and location.equal(apps_file)


def prepare_apps_folder():
    """Return the Apps location if the user-owned folder is ready."""
    path = Path(GLib.get_user_data_dir(), 'andromeda', 'Apps')
    try:
        path.mkdir(mode=0o555, parents=True, exist_ok=True)
        info = path.lstat()
        if not stat.S_ISDIR(info.st_mode) or info.st_uid != os.geteuid():
            return None
        if stat.S_IMODE(info.st_mode) != 0o555:
            os.chmod(path, 0o555, follow_symlinks=False)
    except (OSError, NotImplementedError):
        return None
    return Gio.File.new_for_path(str(path))

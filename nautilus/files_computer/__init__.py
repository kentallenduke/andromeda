__all__ = ['AndromedaFilesComputer', 'AndromedaFolderSizes']


def __getattr__(name):
    # Keep the scanner importable without Nautilus or Gdk.
    if name == 'AndromedaFilesComputer':
        from .menu import AndromedaFilesComputer
        return AndromedaFilesComputer
    if name == 'AndromedaFolderSizes':
        from .sizes import AndromedaFolderSizes
        return AndromedaFolderSizes
    raise AttributeError(name)

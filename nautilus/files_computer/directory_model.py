"""Asynchronous, monitored folder listing for Columns."""
from gi.repository import Gio, GLib

from .callbacks import Signals, guarded

# This stands in for a monitored Gtk.DirectoryList, which GTK 4.24.1 cannot keep safe:
# dispose frees the queued monitor events while their query_info_async is still running and
# the reply then reads the freed event (gtk/gtkdirectorylist.c:257–271, 683–692), and one
# failed query, such as a file removed before its reply, blocks every later event (:607, :673).
_BATCH = 200
_QUERIED = (Gio.FileMonitorEvent.CREATED, Gio.FileMonitorEvent.MOVED_IN,
            Gio.FileMonitorEvent.ATTRIBUTE_CHANGED)
_REMOVED = (Gio.FileMonitorEvent.DELETED, Gio.FileMonitorEvent.MOVED_OUT)


class DirectoryModel:
    def __init__(self, directory, attributes, priority, changed, renamed=None):
        self.directory, self.attributes, self.priority = directory, attributes, priority
        self.changed, self.renamed = changed, renamed
        self.store = Gio.ListStore(item_type=Gio.FileInfo)
        self.signals = Signals()
        self.cancellable = Gio.Cancellable()
        self.monitor = None
        self.loading = False
        self.error = None
        self.infos = {}
        # The newest query for a name is the only one that may still change its row.
        self.queries = {}
        # Names removed while loading, which a later batch can still list.
        self.removed = set()

    def start(self):
        self.loading = True
        try:
            # Watch first, so nothing changes unseen between the listing and the monitor.
            self.monitor = self.directory.monitor_directory(Gio.FileMonitorFlags.WATCH_MOVES, None)
        except GLib.Error:
            self.monitor = None
        else:
            self.signals.connect(self.monitor, 'changed', self._monitor_changed)
        self.directory.enumerate_children_async(self.attributes, Gio.FileQueryInfoFlags.NONE, self.priority,
                                                self.cancellable, self._enumerating)

    @guarded
    def _enumerating(self, directory, result):
        try:
            enumerator = directory.enumerate_children_finish(result)
        except GLib.Error as error:
            if not self.cancellable.is_cancelled():
                self._loaded(error)
            return
        if self.cancellable.is_cancelled():
            enumerator.close_async(self.priority, None, None)
        else:
            enumerator.next_files_async(_BATCH, self.priority, self.cancellable, self._listed)

    @guarded
    def _listed(self, enumerator, result):
        if self.cancellable.is_cancelled():
            enumerator.close_async(self.priority, None, None)
            return
        try:
            batch = enumerator.next_files_finish(result)
        except GLib.Error as error:
            batch = None
            self._loaded(error)
        if not batch:
            enumerator.close_async(self.priority, None, None)
            if batch is not None:
                self._loaded(None)
            return
        added = []
        for info in batch:
            name = info.get_name()
            if name not in self.infos and name not in self.removed:
                self.infos[name] = info
                added.append(info)
        self.store.splice(self.store.get_n_items(), 0, added)
        if self.cancellable.is_cancelled():
            enumerator.close_async(self.priority, None, None)
        else:
            enumerator.next_files_async(_BATCH, self.priority, self.cancellable, self._listed)

    def _loaded(self, error):
        self.loading = False
        self.error = error
        self.removed.clear()
        self.changed()

    @guarded
    def _monitor_changed(self, _monitor, file, other, event):
        # The monitor also reports the folder itself, for example when it is removed.
        if event == Gio.FileMonitorEvent.RENAMED:
            from_here = file.has_parent(self.directory)
            to_here = other is not None and other.has_parent(self.directory)
            if from_here and to_here and self.renamed is not None:
                self.renamed(file.get_basename(), other.get_basename())
            if from_here:
                self._remove(file.get_basename())
            if to_here:
                self._query(other, renamed=from_here)
        elif file.has_parent(self.directory):
            if event in _QUERIED:
                self._query(file)
            elif event in _REMOVED:
                self._remove(file.get_basename())

    def _query(self, file, *, renamed=False):
        name = file.get_basename()
        previous = self.queries.get(name)
        token = self.queries[name] = object(), renamed or (previous is not None and previous[1])
        file.query_info_async(self.attributes, Gio.FileQueryInfoFlags.NONE, self.priority,
                              self.cancellable, self._queried, token)

    @guarded
    def _queried(self, file, result, token):
        name = file.get_basename()
        if self.cancellable.is_cancelled() or self.queries.get(name) is not token:
            return
        del self.queries[name]
        try:
            info = file.query_info_finish(result)
        except GLib.Error:
            # The file is already gone, or unreadable; its removal arrives as its own event.
            pass
        else:
            self.removed.discard(name)
            position = self._position(name)
            self.infos[name] = info
            if position is None:
                self.store.append(info)
            else:
                self.store.splice(position, 1, [info])
        if token[1]:
            # A filtered-out replacement may not produce any visible model changes.
            self.changed()

    def _remove(self, name):
        token = self.queries.pop(name, None)
        if self.loading:
            self.removed.add(name)
        position = self._position(name)
        if position is not None:
            del self.infos[name]
            self.store.remove(position)
        elif token is not None and token[1]:
            self.changed()

    def _position(self, name):
        info = self.infos.get(name)
        if info is not None:
            found, position = self.store.find(info)
            if found:
                return position
        return None

    def stop(self):
        self.cancellable.cancel()
        self.signals.clear()
        if self.monitor is not None:
            self.monitor.cancel()
            self.monitor = None
        self.loading = False
        self.infos.clear()
        self.queries.clear()
        self.removed.clear()
        self.store.remove_all()

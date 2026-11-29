# Alert sounds: AT-SPI investigation

Investigated on 2026-11-13 against `at-spi2-core-2.62.1-1.fc45.x86_64`,
`/usr/lib64/libatspi.so.0` (target `libatspi.so.0.0.1`).
`/usr/share/gir-1.0/Atspi-2.0.gir` is not installed; the typelib is installed.
No accessibility listener was added to the Shell.
The library's SHA-256 is
`a3a4aac07079d665a2037f629882f224c9ad24588685d321fdae6476686409d7`.

The installed library disproves a guarantee that `event.source.get_role()` and
`event.source.get_child_count()` only read event-local cached data:

- `atspi_accessible_get_role`, address `0x28d70`, tests cache bit `0x20` with
  `_atspi_accessible_test_cache` at `0x28da7`. A hit reads the stored role.
  A miss calls `_atspi_dbus_call` at `0x28df4`, using the `GetRole` method string.
- `atspi_accessible_get_child_count`, address `0x289a0`, tests cache bit `0x02`
  at `0x289d7`. A hit reads the cached children's array length. A miss calls
  `_atspi_dbus_get_property` at `0x28a2a`, using the `ChildCount` property string.
- `_atspi_dbus_call` invokes `dbind_method_call_reentrant_va` at `0x3415c`.
  `_atspi_dbus_get_property` invokes `dbind_send_and_allow_reentry`. That helper
  contains a synchronous `dbus_connection_send_with_reply_and_block` call at
  `0x3080f` and an alternate reply-wait loop calling
  `dbus_connection_read_write_dispatch` at `0x30739`.

These are synchronous getters, including when called inside an EventListener
callback. Cache hits can be fast, but an event source reference does not promise
that both cache bits are populated. The event-property dictionary updater,
`_atspi_dbus_update_cache_from_dict`, recognizes `interfaces`, `Attributes`
and `Component.ScreenExtents` (its three property-name comparisons point to
strings at `0xe63f`, `0xdef5` and `0x10a56`). It does not populate the role or
children bits. General accessibility caching is not a non-blocking contract for
new alerts. Reply waiting and possible D-Bus reentrancy on the Shell's thread
do not meet spec 56's requirement. A child count alone also counts children,
not specifically response buttons; examining descendants would require further
getters with the same concern.

Part 3 is therefore **not implemented**. Parts 1 and 2 use only in-process Shell
objects. A future app-alert implementation would need an asynchronous protocol
or an external helper; moving these getters to a Shell idle callback would
still execute them on the Shell's main thread.

Reproduce the inspection without a display or D-Bus:

```sh
rpm -q at-spi2-core
nm -D /usr/lib64/libatspi.so.0
strings -t x /usr/lib64/libatspi.so.0
objdump -d --disassemble=atspi_accessible_get_role /usr/lib64/libatspi.so.0
objdump -d --disassemble=atspi_accessible_get_child_count /usr/lib64/libatspi.so.0
objdump -d --disassemble=_atspi_dbus_call /usr/lib64/libatspi.so.0
objdump -d --disassemble=_atspi_dbus_get_property /usr/lib64/libatspi.so.0
objdump -d --disassemble=dbind_method_call_reentrant_va /usr/lib64/libatspi.so.0
objdump -d --disassemble=dbind_send_and_allow_reentry /usr/lib64/libatspi.so.0
objdump -d --disassemble=_atspi_dbus_update_cache_from_dict /usr/lib64/libatspi.so.0
```

Shell 51's sources were extracted by carving `libshell-51.so` at its first
`GVariant` signature (offset 114872), loading the result with
`Gio.Resource.load`, and reading `/org/gnome/shell/ui/` resources. The private
polkit, keyring, mount-password and network-secret classes all use
`prompt-dialog`. Modal sound classification uses the existing surface style
classes; Andromeda's Wi-Fi replacement uses `andromeda-wifi-dialog`. The
notification hook is `_updateShowingNotification`, reached by both the banner
request handler and delayed queue display. Unlike the already-bound request
callback, this method is looked up at call time. It runs at actual display and
allows first-banner tracking without modifying source `addNotification`.

The installed stock modal classes have no dedicated extension/mount error
dialog: those failures are generally D-Bus errors or notifications. The mapping
recognizes `error-dialog`/`dialog-error` surfaces if a Shell modal uses them;
inline password-error labels do not make an authentication prompt an error
dialog. Ordinary launchers, permission choosers and extension-install prompts
are left silent.

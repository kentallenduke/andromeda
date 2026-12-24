#!/usr/bin/env python3
"""Private dnf5daemon and SessionManager fixture.

SetScenario takes JSON with optional count, security, size, status, command,
target, pending, keepStatus, advisoryError, checkError, resolveError, emptyResolve,
downloadError, downloadFailureStatus, foreignDownload, holdDownload, scheduleError,
invalidateOnSchedule, rebootError, history (newest first with end, status, upgraded and installed counts), historyError,
severity, unauthorized, finishError and cancelDelayMs fields. GetTrace returns the ordered exit calls since SetScenario.
AdvanceDownload moves a held transaction to 56%. FinishDownload releases it. GetCalls returns method counts.
WriteForeignPackage appends to a package; FinishForeignDownload marks the offline update ready.
RewritePackages replaces the installed package database as dnf does after a transaction.
"""
import argparse
from collections import Counter
import json
import time
from pathlib import Path

import gi

gi.require_version('Gio', '2.0')
from gi.repository import Gio, GLib  # noqa: E402

NAME = 'org.rpm.dnf.v0'
ROOT = '/org/rpm/dnf/v0'
CONTROL = 'org.andromeda.FakeDnf5'
SESSION = 'org.gnome.SessionManager'
SESSION_PATH = '/org/gnome/SessionManager'
STATE_FILE = 'offline-transaction-state.toml'


def interface(name, methods):
    methods_xml = []
    for method, inputs, outputs in methods:
        args = ''.join(f'<arg type="{kind}" direction="{direction}"/>'
                       for direction, kinds in [('in', inputs), ('out', outputs)] for kind in kinds)
        methods_xml.append(f'<method name="{method}">{args}</method>')
    xml = f'<node><interface name="{name}">{"".join(methods_xml)}</interface></node>'
    return Gio.DBusNodeInfo.new_for_xml(xml).interfaces[0]


class FakeDnf5:
    def __init__(self, bus, directory):
        self.bus = bus
        self.directory = directory
        self.packages = directory.parent / 'packages'
        self.calls = Counter()
        self.sessions = {}
        self.serial = 0
        self.scenario = {}
        self.download = None
        self.status = ''
        self.trace = []
        self.update_link = directory.parent / 'system-update'
        self.set_pending(False)
        self.register(ROOT, f'{NAME}.SessionManager', [
            ('open_session', ['a{sv}'], ['o']), ('close_session', ['o'], ['b']),
        ])
        self.register(ROOT, CONTROL, [('SetScenario', ['s'], []), ('AdvanceDownload', [], []), ('FinishDownload', [], []),
                                     ('WriteForeignPackage', [], []), ('FinishForeignDownload', [], []), ('RewritePackages', [], []),
                                     ('GetTrace', [], ['as']), ('GetCalls', [], ['a{su}'])])
        self.register(SESSION_PATH, SESSION, [('Reboot', [], [])])

    def register(self, path, name, methods):
        return self.bus.register_object(path, interface(name, methods), self.dispatch, None, None)

    def new_session(self):
        self.serial += 1
        path = f'{ROOT}/session/{self.serial}'
        self.sessions[path] = [
            self.register(path, f'{NAME}.History', [('list', ['a{sv}'], ['aa{sv}'])]),
            self.register(path, f'{NAME}.Offline', [('get_status', [], ['b', 'a{sv}']),
                ('set_finish_action_with_options', ['s', 'a{sv}'], ['b', 's']),
                ('schedule_for_next_boot', ['a{sv}'], ['b', 's']), ('cancel_with_options', ['a{sv}'], ['b', 's'])]),
            self.register(path, f'{NAME}.rpm.Rpm', [('list', ['a{sv}'], ['aa{sv}']), ('upgrade', ['as', 'a{sv}'], [])]),
            self.register(path, f'{NAME}.Advisory', [('list', ['a{sv}'], ['aa{sv}'])]),
            self.register(path, f'{NAME}.Goal', [('resolve', ['a{sv}'], ['a(sssa{sv}a{sv})', 'u']),
                ('do_transaction', ['a{sv}'], [])]),
        ]
        return path

    def set_pending(self, pending):
        self.pending = pending
        self.update_link.unlink(missing_ok=True)
        if pending:
            self.update_link.symlink_to(self.directory)

    def set_status(self, status):
        self.status = status
        if status:
            self.directory.mkdir(exist_ok=True)
            (self.directory / STATE_FILE).write_text(status, encoding='utf-8')
        else:
            (self.directory / STATE_FILE).unlink(missing_ok=True)

    def emit(self, path, signal, signature, *args):
        self.bus.emit_signal(None, path, f'{NAME}.Base', signal, GLib.Variant(signature, args))

    def write_foreign_package(self):
        self.packages.mkdir(exist_ok=True)
        with (self.packages / 'partial.rpm').open('ab') as package:
            package.write(b'data')

    def repeat_progress(self, path):
        if not self.download or self.download[0] != path:
            return False
        self.emit(path, 'download_progress', '(osxx)', path, 'first', 150, 68)
        return True

    def finish(self):
        if self.download:
            path, invocation = self.download
            self.download = None
            error = self.scenario.get('downloadError')
            if error:
                if status := self.scenario.get('downloadFailureStatus'):
                    self.set_status(status)
                    if status == 'download-incomplete':
                        self.write_foreign_package()
                invocation.return_dbus_error(f'{NAME}.Error', error)
            else:
                self.emit(path, 'download_end', '(osus)', path, 'first', 0, '')
                self.emit(path, 'download_end', '(osus)', path, 'second', 1, '')
                self.set_status('download-complete')
                invocation.return_value(None)
        return GLib.SOURCE_REMOVE

    def dispatch(self, _bus, _sender, path, iface, method, args, invocation):
        try:
            reply = self.call(path, iface, method, args, invocation)
            if method == 'cancel_with_options' and self.scenario.get('cancelDelayMs'):
                GLib.timeout_add(self.scenario['cancelDelayMs'], invocation.return_value, reply)
            elif method != 'do_transaction':
                invocation.return_value(reply)
        except (AssertionError, ValueError, KeyError, RuntimeError, OSError) as error:
            invocation.return_dbus_error(f'{NAME}.Error', str(error))

    def call(self, path, iface, method, args, invocation):
        key = f'{iface.rsplit(".", 1)[1]}.list' if method == 'list' else method
        self.calls[key] += 1
        if method in ('set_finish_action_with_options', 'schedule_for_next_boot', 'cancel_with_options', 'Reboot'):
            self.trace.append(args.unpack()[0] if method == 'set_finish_action_with_options' else method)
        args_values = args.unpack()
        if method == 'open_session':
            assert args_values == ({},), 'Unexpected open_session options'
            return GLib.Variant('(o)', (self.new_session(),))
        if method == 'close_session':
            registrations = self.sessions.pop(args_values[0], [])
            for registration in registrations:
                self.bus.unregister_object(registration)
            return GLib.Variant('(b)', (bool(registrations),))
        if method == 'SetScenario':
            self.trace.clear()
            self.scenario = json.loads(args_values[0])
            self.set_pending(self.scenario.get('pending', False))
            if self.scenario.get('foreignDownload'):
                self.write_foreign_package()
                self.set_status('download-incomplete')
            elif not self.scenario.get('keepStatus'):
                self.set_status(self.scenario.get('status', ''))
            return None
        if method == 'AdvanceDownload':
            assert self.download, 'No download is running'
            session_path = self.download[0]
            self.emit(session_path, 'download_progress', '(osxx)', session_path, 'first', 150, 112)
            return None
        if method == 'FinishDownload':
            self.finish()
            return None
        if method == 'WriteForeignPackage':
            self.write_foreign_package()
            return None
        if method == 'FinishForeignDownload':
            self.set_status('download-complete')
            return None
        if method == 'RewritePackages':
            temporary = self.directory.parent / 'packages.tmp'
            temporary.write_text(f'count = {self.scenario.get("count", 295)}\n', encoding='utf-8')
            temporary.replace(self.directory.parent / 'packages.toml')
            return None
        if method == 'GetCalls':
            return GLib.Variant('(a{su})', (dict(self.calls),))
        if method == 'GetTrace':
            return GLib.Variant('(as)', (self.trace,))
        if key == 'History.list':
            options = args_values[0]
            since = options.pop('since')
            assert args.get_child_value(0).lookup_value('since', None).get_type_string() == 'x'
            assert abs(since - (time.time() - 31 * 86400)) < 10
            assert options == {'transaction_attrs': ['end', 'status'], 'package_attrs': ['name']}
            if self.scenario.get('historyError'):
                raise RuntimeError('History unavailable')
            rows = []
            for transaction in self.scenario.get('history', []):
                if transaction['end'] < since:
                    continue
                row = {'end': GLib.Variant('x', transaction['end']),
                       'status': GLib.Variant('s', transaction.get('status', 'Ok'))}
                for action in ['upgraded', 'installed']:
                    packages = [{'name': GLib.Variant('s', f'package-{i}')} for i in range(transaction.get(action, 0))]
                    row[action] = GLib.Variant('aa{sv}', packages)
                rows.append(row)
            return GLib.Variant('(aa{sv})', (rows,))
        if method == 'get_status':
            status = {}
            if self.status:
                status = {key: GLib.Variant('s', value) for key, value in {
                    'status': self.status, 'cmd_line': self.scenario.get('command', 'dnf5daemon-server'),
                    'system_releasever': '45', 'target_releasever': self.scenario.get('target', '45'),
                }.items()}
            return GLib.Variant('(ba{sv})', (self.pending, status))
        if key == 'Rpm.list':
            assert args_values == ({'scope': 'upgrades', 'latest-limit': 1,
                                    'package_attrs': ['nevra', 'download_size']},), 'Unexpected rpm.Rpm.list options'
            assert args.get_child_value(0).lookup_value('latest-limit', None).get_type_string() == 'i', 'latest-limit must be int32'
            if self.scenario.get('checkError'):
                raise RuntimeError('Package list failed')
            count = self.scenario.get('count', 295)
            size = self.scenario.get('size', 1_700_000_000)
            rows = [{'nevra': GLib.Variant('s', f'package-{i}-0:1-1.x86_64'),
                     'download_size': GLib.Variant('t', size // count + (i < size % count))} for i in range(count)]
            return GLib.Variant('(aa{sv})', (rows,))
        if key == 'Advisory.list':
            assert args_values == ({'advisory_attrs': ['advisoryid', 'type', 'severity'], 'availability': 'updates'},), 'Unexpected Advisory.list options'
            if self.scenario.get('advisoryError'):
                raise RuntimeError('Advisories unavailable')
            rows = [{'advisoryid': GLib.Variant('s', f'FEDORA-{i}'), 'type': GLib.Variant('s', kind),
                     'severity': GLib.Variant('s', self.scenario.get('severity', 'low'))}
                    for i, kind in enumerate(['security'] * self.scenario.get('security', 26) + ['bugfix'])]
            return GLib.Variant('(aa{sv})', (rows,))
        if method == 'upgrade':
            assert args_values == ([], {}), 'Unexpected upgrade options'
            return None
        if method == 'resolve':
            assert args_values == ({},), 'Unexpected resolve options'
            items = [('Skipped', '', '', {'reason_skipped': GLib.Variant('s', 'conflict')}, {})] \
                if self.scenario.get('emptyResolve') else [] if self.scenario.get('resolveError') \
                else [('Package', 'Upgrade', 'User', {}, {})]
            return GLib.Variant('(a(sssa{sv}a{sv})u)', (items, 2 if self.scenario.get('resolveError') else 0))
        if method == 'do_transaction':
            options = args_values[0]
            assert options == {'offline': True, 'downloadonly': True, 'interactive': options['interactive']}
            if not options['interactive'] and self.scenario.get('unauthorized'):
                raise RuntimeError('Not authorized')
            assert not self.download, 'Another download is running'
            self.download = (path, invocation)
            self.emit(path, 'download_add_new', '(ossx)', path, 'first', 'first package', 150)
            self.emit(path, 'download_add_new', '(ossx)', path, 'second', 'second package', 50)
            self.emit(path, 'download_progress', '(osxx)', ROOT, 'first', 150, 150)
            self.emit(path, 'download_progress', '(osxx)', path, 'first', 150, 68)
            if self.scenario.get('holdDownload'):
                # The real daemon keeps reporting until the download ends.
                GLib.timeout_add(250, self.repeat_progress, path)
            else:
                GLib.timeout_add(400, self.finish)
            return None
        if method == 'set_finish_action_with_options':
            action, options = args_values
            assert options == {'interactive': True} and action in ('reboot', 'poweroff')
            if self.scenario.get('finishError'):
                return GLib.Variant('(bs)', (False, 'Could not set action'))
            self.calls[action] += 1
            return GLib.Variant('(bs)', (True, ''))
        if method == 'schedule_for_next_boot':
            assert args_values == ({'interactive': True},), 'Unexpected schedule options'
            if self.scenario.get('scheduleError'):
                if self.scenario.get('invalidateOnSchedule'):
                    self.set_status('')
                return GLib.Variant('(bs)', (False, 'Could not schedule'))
            self.set_pending(True)
            self.set_status('ready')
            return GLib.Variant('(bs)', (True, ''))
        if method == 'cancel_with_options':
            assert args_values == ({'interactive': True},), 'Unexpected cancel options'
            self.set_pending(False)
            self.set_status('download-complete')
            return GLib.Variant('(bs)', (True, ''))
        if method == 'Reboot':
            if self.scenario.get('rebootError', True):
                raise RuntimeError('Restart dismissed')
            return None
        raise RuntimeError(f'Unexpected method: {iface}.{method}')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--bus-address', required=True)
    parser.add_argument('--state-directory', type=Path, required=True)
    args = parser.parse_args()
    flags = Gio.DBusConnectionFlags.AUTHENTICATION_CLIENT | Gio.DBusConnectionFlags.MESSAGE_BUS_CONNECTION
    bus = Gio.DBusConnection.new_for_address_sync(args.bus_address, flags, None, None)
    FakeDnf5(bus, args.state_directory)
    for name in [NAME, SESSION]:
        bus.call_sync('org.freedesktop.DBus', '/org/freedesktop/DBus', 'org.freedesktop.DBus',
                      'RequestName', GLib.Variant('(su)', (name, 4)), None, Gio.DBusCallFlags.NONE, 5000, None)
    GLib.MainLoop.new(None, False).run()


if __name__ == '__main__':
    main()

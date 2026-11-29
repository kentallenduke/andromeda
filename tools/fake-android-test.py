#!/usr/bin/env python3
"""Socket-free checks for the walkthrough phone's identity filter and commands."""
import importlib.util
from pathlib import Path
import tempfile
import threading
from types import SimpleNamespace
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('fake_android', Path(__file__).with_name('fake-android.py'))
fake = importlib.util.module_from_spec(spec)
spec.loader.exec_module(fake)


class PhoneTests(unittest.TestCase):
    def test_status_key_matches_the_daemon_vector(self):
        fixtures = Path(__file__).resolve().parents[1] / 'connect/daemon/tests/fixtures'
        certificates = [fixtures / 'rsa-cert.pem', fixtures / 'ec-cert.pem']
        self.assertEqual(fake.verification_key(certificates, 1_700_000_000), '5F3E1975')
        self.assertEqual(fake.verification_key(certificates[::-1], 1_700_000_000), '5F3E1975')

    def test_other_computer_is_closed_before_tls_or_pin(self):
        phone = fake.Phone.__new__(fake.Phone)
        phone.args = SimpleNamespace(only='nested-id')
        phone.online = True
        phone.lock = threading.RLock()
        phone.link = None
        phone.pending = None
        stream = SimpleNamespace(settimeout=lambda _: None, close=lambda: None)
        phone.context = lambda **_: self.fail('wrong computer reached TLS')
        with patch.object(fake, 'read_packet', return_value={
                'type': 'kdeconnect.identity', 'body': {'deviceId': 'live-id'}}):
            phone.linked(stream)
        self.assertIsNone(phone.link)

    def test_selected_peer_reaches_tls_but_offline_does_not(self):
        phone = fake.Phone.__new__(fake.Phone)
        phone.args = SimpleNamespace(only='nested-id')
        phone.lock = threading.RLock()
        phone.link = None
        phone.pending = None
        reached = []
        def context(**_):
            reached.append(True)
            raise ValueError('stop at the TLS boundary')
        phone.context = context
        stream = SimpleNamespace(settimeout=lambda _: None, close=lambda: None)
        with patch.object(fake, 'read_packet', return_value={
                'type': 'kdeconnect.identity', 'body': {'deviceId': 'nested-id'}}):
            for online in (False, True):
                phone.online = online
                phone.linked(stream)
        self.assertEqual(len(reached), 1)

    def test_sftp_reply_defaults_overrides_delay_and_original_link(self):
        phone = fake.Phone.__new__(fake.Phone)
        phone.lock = threading.RLock()
        packets, deferred = [], []
        stream = SimpleNamespace(getsockname=lambda: ('10.99.0.1', 1716),
                                 sendall=lambda data: packets.append(fake.json.loads(data)))
        phone.link = stream
        phone.sftp = {}
        class Thread:
            def __init__(self, target, **_):
                self.target = target
            def start(self):
                deferred.append(self.target)
        with patch.object(fake.threading, 'Thread', Thread):
            phone.sftp_reply(stream)
            deferred.pop()()
            body = packets[-1]['body']
            self.assertEqual(packets[-1]['type'], 'kdeconnect.sftp')
            self.assertEqual((body['ip'], body['port'], body['user'], body['path']),
                             ('10.99.0.1', 1739, 'kdeconnect', '/storage/emulated/0'))
            self.assertEqual(len(body['password']), 32)
            phone.command({'command': 'sftp', 'wrongIp': True, 'password': 'fixture',
                           'path': '/custom', 'port': 1740, 'delay': 11})
            phone.sftp_reply(stream)
            with patch.object(fake.time, 'sleep') as sleep:
                deferred.pop()()
                sleep.assert_called_once_with(11)
            body = packets[-1]['body']
            self.assertEqual((body['ip'], body['password'], body['port'], body['path']),
                             ('192.0.2.123', 'fixture', 1740, '/custom'))
            count = len(packets)
            phone.command({'command': 'sftp', 'noAnswer': True})
            phone.sftp_reply(stream)
            self.assertFalse(deferred)
            self.assertEqual(len(packets), count)
            phone.command({'command': 'sftp'})
            phone.sftp_reply(stream)
            phone.link = None
            deferred.pop()()
            self.assertEqual(len(packets), count)

    def test_offline_online_and_unpair_preserve_identity(self):
        phone = fake.Phone.__new__(fake.Phone)
        phone.lock = threading.RLock()
        phone.link = None
        phone.online = True
        phone.paired = True
        phone.pending = 1
        packets, announcements = [], []
        phone.send = packets.append
        phone.announce = lambda: announcements.append(True)
        with tempfile.TemporaryDirectory() as directory:
            phone.state = Path(directory)
            (phone.state / 'paired').touch()
            phone.command({'command': 'offline'})
            self.assertFalse(phone.online)
            self.assertTrue(phone.paired)
            phone.command({'command': 'online'})
            self.assertTrue(phone.online)
            self.assertEqual(len(announcements), 1)
            phone.command({'command': 'unpair'})
            self.assertFalse(phone.paired)
            self.assertIsNone(phone.pending)
            self.assertFalse((phone.state / 'paired').exists())
            self.assertEqual(packets[-1]['body'], {'pair': False})


if __name__ == '__main__':
    unittest.main()

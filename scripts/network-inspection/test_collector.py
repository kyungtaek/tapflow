import unittest
from collector import socket_owner
from http_inspection import public_headers, public_url
class CollectorTest(unittest.TestCase):
    def test_owner_requires_exact_tuple(self):
        table = 'p123\nn127.0.0.1:65432->127.0.0.1:41001\np456\nn127.0.0.1:5432->127.0.0.1:41001\n'
        self.assertEqual(socket_owner(table,'127.0.0.1:5432->127.0.0.1:41001'),456)
        self.assertIsNone(socket_owner(table,'127.0.0.1:5432->127.0.0.1:41002'))
    def test_credentials(self):
        self.assertEqual(public_headers({'Authorization':'secret','Accept':'json'}),{'Authorization':'[redacted]','Accept':'json'})
        self.assertEqual(public_url('https://user:pass@qa.test/api?token=secret&n=2'),'https://qa.test/api?token=%5Bredacted%5D&n=2')

    def test_url_bearing_headers_are_omitted(self):
        headers = {'LoCaTiOn': '/next?token=private', 'reFeRer': 'https://user:pass@qa.test',
                   'REFERRER': 'https://qa.test/?session=private', 'Content-Type': 'text/plain'}
        self.assertEqual(public_headers(headers), {'Content-Type': 'text/plain'})

    def test_only_opening_record_marks_request_start(self):
        import json
        from types import SimpleNamespace
        from unittest.mock import Mock
        from collector import Inspector
        inspector = Inspector(None)
        writer = Mock()
        writer.is_closing.return_value = False
        writer.transport.get_write_buffer_size.return_value = 0
        inspector.connections['c'] = writer
        req = SimpleNamespace(timestamp_start=0, method='GET', pretty_url='http://qa.test/', headers={}, raw_content=b'')
        flow = SimpleNamespace(client_conn=SimpleNamespace(id='c'), id='f', request=req, response=None, error=None)
        inspector.requestheaders(flow)
        inspector.ready_clients.add(writer)
        inspector.requestheaders(flow)
        inspector.request(flow)
        inspector.response(flow)
        inspector.error(flow)
        entries = [json.loads(call.args[0])['entry'] for call in writer.write.call_args_list]
        self.assertEqual([(e['id'], e.get('requestStart')) for e in entries],
                         [('f', None), ('f', True), ('f', None), ('f', None), ('f', None)])


class StartupTest(unittest.TestCase):
    def setUp(self):
        import tempfile
        from pathlib import Path
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.base = Path(self.temp.name)
        self.control = self.base / 'agent.sock'
        (self.base / 'ca.key').write_bytes(b'fixture key\n')
        (self.base / 'ca.key').chmod(0o600)
        (self.base / 'ca.pem').write_bytes(b'fixture certificate\n')

    def test_recovers_after_sigkill_and_removes_combined_key_on_normal_exit(self):
        import subprocess
        import sys
        from pathlib import Path
        from collector import collector_runtime
        script = """
from collector import collector_runtime
from pathlib import Path
import sys, time
with collector_runtime(Path(sys.argv[1]), Path(sys.argv[2])) as (conf, control):
    print(conf, flush=True)
    time.sleep(120)
"""
        child = subprocess.Popen([sys.executable, '-c', script, str(self.base), str(self.control)],
                                 cwd=Path(__file__).parent, stdout=subprocess.PIPE, text=True)
        try:
            conf = Path(child.stdout.readline().strip())
            self.assertTrue(self.control.is_socket())
            with self.assertRaisesRegex(RuntimeError, 'already running'):
                with collector_runtime(self.base, self.control):
                    self.fail('duplicate collector acquired the lock')
            self.assertTrue(self.control.is_socket())
        finally:
            child.kill()
            child.wait(5)
            child.stdout.close()
        self.assertTrue(self.control.is_socket())
        with collector_runtime(self.base, self.control) as (recovered, _):
            self.assertEqual(recovered, conf)
            self.assertEqual(len(list(self.base.rglob('mitmproxy-ca.pem'))), 1)
        self.assertFalse(self.control.exists())
        self.assertFalse((conf / 'mitmproxy-ca.pem').exists())

    def test_refuses_unrelated_socket_and_regular_file(self):
        import socket
        from collector import collector_runtime
        with socket.socket(socket.AF_UNIX) as listener:
            listener.bind(str(self.control))
            listener.listen()
            with self.assertRaisesRegex(RuntimeError, 'unrecognized'):
                with collector_runtime(self.base, self.control):
                    self.fail('replaced foreign listener')
            with socket.socket(socket.AF_UNIX) as peer:
                peer.connect(str(self.control))
        self.control.unlink()
        self.control.write_text('unrelated')
        with self.assertRaisesRegex(RuntimeError, 'unrecognized'):
            with collector_runtime(self.base, self.control):
                self.fail('replaced unrelated file')
        self.assertEqual(self.control.read_text(), 'unrelated')

    def test_requires_provisioned_ca_and_private_directory(self):
        from collector import collector_runtime
        (self.base / 'ca.key').unlink()
        with self.assertRaises(FileNotFoundError):
            with collector_runtime(self.base, self.control):
                self.fail('created new signing key')
        self.assertFalse(self.control.exists())
        self.assertFalse(list(self.base.rglob('mitmproxy-ca.pem')))
        self.base.chmod(0o755)
        with self.assertRaisesRegex(RuntimeError, 'owner-only'):
            with collector_runtime(self.base, self.control):
                self.fail('accepted shared directory')

class EncodedPreviewTest(unittest.TestCase):
    def test_compressed_json_is_bounded_and_redacted(self):
        import gzip
        import zlib
        from types import SimpleNamespace
        from http_inspection import LIMIT, preview
        for coding, compress in [('gzip', gzip.compress), ('deflate', zlib.compress)]:
            for raw, expected in [(b'{"token":"private"}', ('{"token": "[redacted]"}', False)),
                                  (b'a' * (LIMIT + 1), ('', True))]:
                message = SimpleNamespace(raw_content=compress(raw), headers={'content-type':'application/json','content-encoding':coding})
                self.assertEqual(preview(message), expected)


class SubscriptionTest(unittest.IsolatedAsyncioTestCase):
    async def test_first_record_follows_app_verification_and_opt_in(self):
        import json
        from pathlib import Path
        import plistlib
        from tempfile import TemporaryDirectory
        from unittest.mock import AsyncMock, Mock, patch
        from collector import Inspector

        with TemporaryDirectory() as directory:
            udid = '11111111-1111-1111-1111-111111111111'
            data = Path(directory) / udid / 'data'
            relative = Path('Containers/Bundle/Application/22222222-2222-2222-2222-222222222222/Probe.app')
            app = data / relative
            runtime_app = Path(directory) / 'RuntimeRoot/Applications/Probe.app'
            other_app = Path(directory) / '33333333-3333-3333-3333-333333333333/data' / relative
            for fixture in (app, runtime_app, other_app):
                fixture.mkdir(parents=True)
                (fixture / 'Probe').touch()
                (fixture / 'Info.plist').write_bytes(plistlib.dumps({
                    'CFBundleIdentifier': 'com.test.probe', 'CFBundleExecutable': 'Probe',
                }))
            alias = app.with_name('Alias.app')
            alias.mkdir()
            (alias / 'Info.plist').write_bytes((app / 'Info.plist').read_bytes())
            (alias / 'Probe').symlink_to(runtime_app / 'Probe')
            error = [{'error': 'Cannot bind inspector to the selected installed app'}]
            devices = json.dumps({'devices': {'runtime': [{'udid': udid, 'dataPath': str(data)}]}})
            for flags, container, executable, expected in [
                ({'ackReady': True}, app, app / 'Probe', [{'ready': True}, {'entry': 'first'}]),
                ({}, app, app / 'Probe', [{'entry': 'first'}]),
                ({'ackReady': True}, app, other_app / 'Probe', error),
                ({'ackReady': True}, runtime_app, runtime_app / 'Probe', error),
                ({'ackReady': True}, other_app, other_app / 'Probe', error),
                ({'ackReady': True}, alias, alias / 'Probe', error),
            ]:
                with self.subTest(flags=flags, container=container, executable=executable):
                    inspector = Inspector(None)
                    reader, writer = AsyncMock(), Mock()
                    path = str(executable.resolve())
                    req = dict(udid=udid, bundleId='com.test.probe', executablePath=str(executable), **flags)
                    reader.readline.return_value = json.dumps(req).encode() + b'\n'
                    records = []

                    def record(line):
                        message = json.loads(line)
                        if 'ready' in message:
                            self.assertIs(inspector.watches[path], writer)
                        records.append(message)

                    def simctl(*args):
                        if args[2:] == ('get_app_container', udid, 'com.test.probe', 'app'):
                            return str(container)
                        if args[2:] == ('list', 'devices', '--json'):
                            return devices
                        self.fail(args)

                    writer.write.side_effect = record
                    reader.read.side_effect = lambda _: inspector.watches[path].write(b'{"entry":"first"}\n')
                    with patch('collector.output', new=AsyncMock(side_effect=simctl)):
                        await inspector.subscribe(reader, writer)
                    self.assertEqual(records, expected)
                    self.assertEqual(inspector.watches, {})
                    self.assertEqual(inspector.ready_clients, set())

    async def test_pending_lookup_cannot_move_to_replacement_watch(self):
        import asyncio
        from types import SimpleNamespace
        from unittest.mock import Mock, patch
        from collector import Inspector
        inspector = Inspector(None)
        path = '/private/fixture/Probe'
        first, replacement = Mock(), Mock()
        for writer in (first, replacement):
            writer.is_closing.return_value = False
        inspector.watches[path] = first
        started, finish = asyncio.Event(), asyncio.Event()
        async def lookup(*args):
            started.set()
            await finish.wait()
            return 'p123\nn127.0.0.1:60000->127.0.0.1:49181\n'

        def pidpath(pid, buffer, size):
            buffer.value = path.encode()
            return len(buffer.value)

        def client(cid):
            return SimpleNamespace(id=cid, sockname=('127.0.0.1', 49181), peername=('127.0.0.1', 60000))

        with patch('collector.output', new=lookup), patch('collector.PROC.proc_pidpath', side_effect=pidpath):
            pending = asyncio.create_task(inspector.client_connected(client('old')))
            await started.wait()
            inspector.watches[path] = replacement
            finish.set()
            await pending
            await inspector.client_connected(client('fresh'))
        self.assertEqual(inspector.connections, {'fresh': replacement})


class UpgradeTest(unittest.IsolatedAsyncioTestCase):
    async def test_upgraded_connection_forwards_frames_with_bounded_history(self):
        import asyncio
        from pathlib import Path
        from tempfile import TemporaryDirectory
        from unittest.mock import AsyncMock, patch
        from wsproto.connection import Connection, ConnectionType
        from wsproto.events import BytesMessage
        from collector import Inspector, create_master

        # The application payload is never exposed to the inspector. Both endpoints check
        # whole frames so clipping or dropping the currently forwarded TCP chunk fails.
        client = Connection(ConnectionType.CLIENT)
        server = Connection(ConnectionType.SERVER)
        rounds = 128
        body = b'x' * 4096

        async def echo(reader, writer):
            try:
                await reader.readuntil(b'\r\n\r\n')
                writer.write(b'HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\n'
                             b'Upgrade: websocket\r\nSec-WebSocket-Accept: s3pPLMBiTxaQ9kYGzzhZRbK+xOo=\r\n\r\n')
                while data := await reader.read(16384):
                    server.receive_data(data)
                    for event in server.events():
                        writer.write(server.send(event))
                    await writer.drain()
            finally:
                writer.close()

        class Observer:
            max_chunks = 0
            observed = 0

            def tcp_message(self, flow):
                self.max_chunks = max(self.max_chunks, len(flow.messages))
                self.observed += 1

            def running(self):
                listening.set()

        with TemporaryDirectory() as directory:
            master = create_master(Path(directory), 0)
            inspector, observer = Inspector(None), Observer()
            listening = asyncio.Event()
            # The test exercises the HTTP proxy. Its separate agent control socket is unused.
            with patch.object(inspector, 'running', new=AsyncMock()):
                master.addons.add(inspector, observer)
                task = asyncio.create_task(master.run())
                try:
                    async with asyncio.timeout(10), await asyncio.start_server(echo, '127.0.0.1', 0) as origin:
                        await listening.wait()
                        host, port = master.addons.get('proxyserver').listen_addrs()[0][:2]
                        reader, writer = await asyncio.open_connection(host, port)
                        try:
                            endpoint = f'127.0.0.1:{origin.sockets[0].getsockname()[1]}'
                            writer.write((f'GET http://{endpoint}/ws HTTP/1.1\r\nHost: {endpoint}\r\n'
                                          'Connection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\n'
                                          'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n').encode())
                            self.assertIn(b' 101 ', await reader.readuntil(b'\r\n\r\n'))
                            for n in range(rounds):
                                payload = n.to_bytes(2) + body
                                writer.write(client.send(BytesMessage(data=payload)))
                                events = []
                                while not events or not events[-1].message_finished:
                                    data = await reader.read(16384)
                                    self.assertTrue(data)
                                    client.receive_data(data)
                                    events.extend(client.events())
                                self.assertEqual(b''.join(e.data for e in events), payload)
                            self.assertGreaterEqual(observer.observed, 2 * rounds)
                            self.assertLessEqual(observer.max_chunks, 1)
                        finally:
                            writer.close()
                            await writer.wait_closed()
                finally:
                    master.shutdown()
                    await task

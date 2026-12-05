import asyncio
import json
from argparse import Namespace
from contextlib import AsyncExitStack
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import AsyncMock, Mock, patch

from mitmproxy import certs, options
from mitmproxy.proxy.mode_servers import ServerInstance
from mitmproxy.tools.dump import DumpMaster

from android_collector import AndroidProxy, CaptureError, CaptureOutput, RestoreError, app_identity, selected_transport, stop_guest, release_reverse, capture_resources, watch


class AndroidCollectorTest(unittest.IsolatedAsyncioTestCase):
    async def test_pins_avd_before_guest_operations(self):
        listing = 'List of devices attached\nemulator-5592 device product:sdk model:Test transport_id:17'
        with patch('android_collector.adb_run', new_callable=AsyncMock) as run:
            run.side_effect = [listing, 'Demo\nOK', 'emulator-5592']
            self.assertEqual(await selected_transport('/adb', 'emulator-5592', 'avd:Demo'), '17')
            self.assertEqual(run.await_args.args, ('/adb', '-t', '17', 'get-serialno'))
            run.side_effect = [listing, 'Other\nOK']
            with self.assertRaises(CaptureError):
                await selected_transport('/adb', 'emulator-5592', 'avd:Demo')

    async def test_overload_and_guest_restore_failures_are_visible(self):
        pipe = Mock()
        pipe.is_closing.return_value = False
        sink = CaptureOutput(pipe)
        sink.write(b'first')
        pipe.write.assert_called_once_with(b'first')
        sink.close()
        self.assertTrue(sink.is_closing())
        self.assertTrue(sink.overloaded.is_set())
        child = Mock()
        child.wait = AsyncMock()
        child.returncode = 74
        with self.assertRaises(RestoreError):
            await stop_guest(child, False)
        child.returncode = 137
        with self.assertRaises(RestoreError):
            await stop_guest(child, False)
        child.returncode = 0
        await stop_guest(child, True)

    async def test_disconnect_during_guest_and_reverse_cleanup_reports_uncertain_restore(self):
        child = Mock()
        child.wait = AsyncMock()
        child.returncode = 74
        disconnected = AsyncMock(side_effect=CaptureError('transport disconnected'))
        with self.assertRaises(RestoreError):
            async with AsyncExitStack() as stack:
                stack.push_async_callback(release_reverse, disconnected, '41986', 37201)
                stack.push_async_callback(stop_guest, child, True)
        disconnected.assert_awaited_once_with('reverse', '--list')

    async def test_stop_arriving_during_cleanup_waits_for_the_guest_verdict(self):
        started, release = asyncio.Event(), asyncio.Event()
        async def restore():
            started.set()
            await release.wait()
            raise RestoreError('device disconnected')
        async def worker():
            async with capture_resources() as stack:
                stack.push_async_callback(restore)
                raise CaptureError('capture overloaded')
        task = asyncio.create_task(worker())
        await started.wait()
        task.cancel()
        await asyncio.sleep(0)
        self.assertFalse(task.done())
        release.set()
        with self.assertRaises(RestoreError):
            await task

    async def test_stop_during_reverse_allocation_releases_the_exact_mapping(self):
        stop = asyncio.get_running_loop().create_future()
        host = None
        async def adb(_adb, _flag, transport, *cmd):
            nonlocal host
            self.assertEqual(transport, '5')
            if cmd[0] == 'push':
                return ''
            if cmd[:2] == ('reverse', 'tcp:0'):
                host = cmd[2]
                stop.set_result(None)
                return '34343'
            if cmd == ('reverse', '--list'):
                return 'emulator-5592 tcp:34343 ' + host
            self.assertEqual(cmd, ('reverse', '--remove', 'tcp:34343'))
            return ''
        with TemporaryDirectory() as folder:
            home = Path(folder)
            conf = home / '.tapflow/inspection-pki/android-conf'
            conf.mkdir(parents=True)
            certs.CertStore.from_store(conf, 'mitmproxy', 2048)
            args = Namespace(serial='emulator-5592', avd='avd:Demo', package='dev.example.qa',
                             adb='/adb', helper=__file__)
            with patch('android_collector.Path.home', return_value=home), \
                 patch('android_collector.selected_transport', return_value='5'), \
                 patch('android_collector.app_identity', return_value=('0', '10013')), \
                 patch('android_collector.adb_run', side_effect=adb) as run:
                await watch(args, Mock(), stop)
                self.assertEqual(run.await_args.args[-3:], ('reverse', '--remove', 'tcp:34343'))

    async def test_requires_one_package_per_uid_in_the_active_user(self):
        async def lookup(rows, user='10'):
            return await app_identity(AsyncMock(side_effect=[user, rows]), 'org.example.qa')
        self.assertEqual(await lookup('package:org.example.qa uid:1010011\npackage:org.example.other uid:1010012'),
                         ('10', '1010011'))
        for rows in ('package:org.example.qa uid:1010011\npackage:org.example.other uid:1010011',
                     'package:org.example.qa uid:10011', 'package:org.example.other uid:1010011'):
            with self.assertRaises(CaptureError):
                await lookup(rows)

    async def test_same_endpoint_selected_passthrough_and_unauthenticated(self):
        class Entries:
            def __init__(self):
                self.lines = []
                self.transport = self
            def get_write_buffer_size(self):
                return 0
            def write(self, data):
                self.lines.append(json.loads(data)['entry'])
            def is_closing(self):
                return False

        arrivals = []
        async def origin(reader, writer):
            headers = await reader.readuntil(b'\r\n\r\n')
            arrivals.append(headers)
            writer.write(b'HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 11\r\nConnection: close\r\n\r\n{"ok":true}')
            await writer.drain()
            writer.close()

        with TemporaryDirectory() as conf:
            master = DumpMaster(options.Options(confdir=conf, server=False), with_termlog=False, with_dumper=False)
            sink = Entries()
            addon = AndroidProxy(sink, ServerInstance.make('regular', master.addons.get('proxyserver')), 'test-secret')
            master.addons.add(addon)
            running = asyncio.create_task(master.run())
            try:
                async with asyncio.timeout(12), await asyncio.start_server(origin, '127.0.0.1', 0) as target, \
                        await asyncio.start_server(addon.accept, '127.0.0.1', 0) as gateway:
                    await addon.listening.wait()
                    port = gateway.sockets[0].getsockname()[1]
                    api = f'127.0.0.1:{target.sockets[0].getsockname()[1]}'

                    async def fetch(header):
                        reader, writer = await asyncio.open_connection('127.0.0.1', port)
                        writer.write((header + '\n' + f'GET http://{api}/same HTTP/1.1\r\nHost: {api}\r\nConnection: close\r\n\r\n').encode())
                        data = await reader.read()
                        writer.close()
                        await writer.wait_closed()
                        return data

                    self.assertIn(b'200 OK', await fetch('test-secret inspect'))
                    self.assertFalse(sink.lines)
                    addon.active = True
                    self.assertIn(b'200 OK', await fetch('test-secret pass'))
                    self.assertFalse(sink.lines)
                    self.assertFalse(await fetch('wrong-secret inspect'))
                    self.assertIn(b'200 OK', await fetch('test-secret inspect'))
                    self.assertEqual(len(arrivals), 3)
                    self.assertEqual(len({e['id'] for e in sink.lines}), 1)
                    self.assertTrue(sink.lines[0]['requestStart'])
                    self.assertEqual(sink.lines[-1]['status'], 200)
                    self.assertEqual(json.loads(sink.lines[-1]['responseBody']), {'ok': True})
            finally:
                addon.stop()
                master.shutdown()
                await running

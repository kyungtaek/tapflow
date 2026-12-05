"""Run one authenticated proxy for a selected Android emulator and installed app."""
import argparse
import asyncio
from contextlib import AsyncExitStack, asynccontextmanager
import hashlib
import os
from pathlib import Path
import re
import secrets
import signal
import sys

from mitmproxy import options
from mitmproxy.proxy.mode_servers import ServerInstance
from mitmproxy.tools.dump import DumpMaster

from http_inspection import HTTPRecorder


class CaptureError(Exception):
    pass


class RestoreError(CaptureError):
    pass


async def adb_run(adb, *args):
    child = await asyncio.create_subprocess_exec(adb, *args, stdout=asyncio.subprocess.PIPE,
                                                 stderr=asyncio.subprocess.DEVNULL)
    try:
        data, _ = await asyncio.wait_for(child.communicate(), 5)
        if child.returncode:
            raise CaptureError('ADB could not configure inspection on the selected emulator.')
        return data.decode().strip()
    finally:
        if child.returncode is None:
            child.kill()
            await child.wait()


async def selected_transport(adb, serial, avd_id):
    listing = await adb_run(adb, 'devices', '-l')
    transports = [m.group(1) for line in listing.splitlines()
                  if (m := re.fullmatch(re.escape(serial) + r'\s+device\s+.*\btransport_id:(\d+)(?:\s.*)?', line))]
    if len(transports) != 1:
        raise CaptureError('The selected Android emulator transport is unavailable.')
    transport = transports[0]
    # 'emu' talks to the emulator console by serial; the transport check that
    # follows catches disconnect or port reuse while the console was answering.
    avd = (await adb_run(adb, '-s', serial, 'emu', 'avd', 'name')).splitlines()
    if not avd or 'avd:' + avd[0] != avd_id or await adb_run(adb, '-t', transport, 'get-serialno') != serial:
        raise CaptureError('The Android Emulator assigned to this session has changed.')
    return transport


async def app_identity(run, package):
    if not re.fullmatch(r'[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z][A-Za-z0-9_]*)+', package):
        raise CaptureError('Invalid Android package.')
    user = await run('shell', 'am', 'get-current-user')
    if not re.fullmatch(r'[0-9]+', user):
        raise CaptureError('Cannot identify the active Android user.')
    packages = await run('shell', 'cmd', 'package', 'list', 'packages', '--user', user, '-U')
    matches = re.findall(r'^package:([^\s]+) uid:(\d+)\s*$', packages, re.M)
    uids = {uid for name, uid in matches if name == package}
    if len(uids) != 1:
        raise CaptureError('The selected package is not installed for the active Android user.')
    uid = uids.pop()
    if int(uid) // 100000 != int(user) or int(uid) % 100000 < 10000 or {n for n, u in matches if u == uid} != {package}:
        raise CaptureError('The selected Android app requires its own application UID.')
    return user, uid


class CaptureOutput:
    """Wake the owning lease if the shared recorder exceeds its pipe buffer."""
    def __init__(self, pipe):
        self.pipe = pipe
        self.transport = pipe.transport
        self.overloaded = asyncio.Event()

    def write(self, data):
        self.pipe.write(data)

    def is_closing(self):
        return self.pipe.is_closing() or self.overloaded.is_set()

    def close(self):
        self.overloaded.set()


class AndroidProxy(HTTPRecorder):
    def __init__(self, output, instance, secret):
        super().__init__()
        self.output = output
        self.ready_clients.add(output)
        self.instance = instance
        self.secret = secret.encode()
        self.active = False
        self.selected = set()
        self.peers = set()
        self.listening = asyncio.Event()

    def running(self):
        self.listening.set()

    def client_connected(self, client):
        if client.peername in self.selected:
            self.connections[client.id] = self.output

    async def accept(self, reader, writer):
        # Only shell receives the credential over ADB stdin. The emulator's reverse port
        # and the host loopback listener can both be reached by other local processes.
        peer = writer.get_extra_info('peername')
        try:
            if len(self.peers) >= 256:
                return
            self.peers.add(writer)
            header = await asyncio.wait_for(reader.readline(), 3)
            token, _, route = header.partition(b' ')
            if not secrets.compare_digest(token, self.secret) or route not in (b'inspect\n', b'pass\n'):
                return
            if self.active and route == b'inspect\n':
                self.selected.add(peer)
            await self.instance.handle_stream(reader, writer)
        except (OSError, EOFError, TimeoutError, ValueError):
            pass
        finally:
            self.selected.discard(peer)
            self.peers.discard(writer)
            writer.close()

    def stop(self):
        for writer in list(self.peers):
            writer.close()


@asynccontextmanager
async def capture_resources():
    stack = AsyncExitStack()
    try:
        yield stack
    finally:
        # Stop may arrive after an overflow or disconnect has already begun cleanup.
        cleanup = asyncio.create_task(stack.aclose())
        try:
            await asyncio.shield(cleanup)
        except asyncio.CancelledError:
            await cleanup
            raise


async def release_reverse(run, reverse, port):
    try:
        mappings = (await run('reverse', '--list')).splitlines()
        if any(line.split()[-2:] == [f'tcp:{reverse}', f'tcp:{port}'] for line in mappings):
            await run('reverse', '--remove', f'tcp:{reverse}')
    except (CaptureError, OSError, TimeoutError) as exc:
        # A lost transport can also have interrupted the guest's restore callback.
        raise RestoreError('Reconnect the emulator and verify its proxy and ADB reverse mappings.') from exc


async def stop_guest(child, ready):
    # EOF reaches app_process even when its host-side owner dies. Let it restore the
    # device's previous proxy before tearing down the ADB reverse mapping.
    child.stdin.close()
    try:
        await asyncio.wait_for(child.wait(), 6)
    except TimeoutError:
        child.terminate()
        await child.wait()
        raise RestoreError('Android proxy restoration timed out. Run the gateway recovery command.')
    # A signalled gateway may already have installed the proxy before it announced READY.
    signalled = child.returncode < 0 or child.returncode >= 128
    if child.returncode == 74 or signalled or (ready and child.returncode != 0):
        raise RestoreError('Could not restore the Android proxy. Run the gateway recovery command.')


async def watch(args, output, stop):
    if not re.fullmatch(r'emulator-[0-9]+', args.serial):
        raise CaptureError('Android inspection requires a local Android Emulator.')
    if not all(Path(p).is_absolute() for p in (args.adb, args.helper)):
        raise CaptureError('ADB and the bundled Android helper require absolute paths.')
    transport = await selected_transport(args.adb, args.serial, args.avd)
    async def run(*cmd):
        return await adb_run(args.adb, '-t', transport, *cmd)
    if stop.done():
        return
    user, uid = await app_identity(run, args.package)
    if stop.done():
        return
    conf = Path.home() / '.tapflow/inspection-pki/android-conf'
    if not (conf / 'mitmproxy-ca.pem').is_file():
        raise CaptureError('Run setup-collector.sh --android on the agent host first.')
    opts = options.Options(confdir=str(conf), server=False, websocket=False, rawtcp=True)
    master = DumpMaster(opts, with_termlog=False, with_dumper=False)
    opts.update(connection_strategy='lazy', onboarding=False, stream_large_bodies='8k')
    instance = ServerInstance.make('regular', master.addons.get('proxyserver'))
    secret = secrets.token_hex(32)
    sink = CaptureOutput(output)
    proxy = AndroidProxy(sink, instance, secret)
    master.addons.add(proxy)
    async with capture_resources() as stack:
        master_task = asyncio.create_task(master.run())
        async def stop_master():
            master.shutdown()
            await master_task
        stack.push_async_callback(stop_master)
        await asyncio.wait_for(proxy.listening.wait(), 4)
        server = await stack.enter_async_context(await asyncio.start_server(proxy.accept, '127.0.0.1', 0, limit=256))
        stack.callback(proxy.stop)
        port = server.sockets[0].getsockname()[1]
        # Push a content-addressed jar. An existing helper can still be running on the device.
        digest = hashlib.sha256(Path(args.helper).read_bytes()).hexdigest()
        jar = '/data/local/tmp/tapflow-inspection-' + digest + '.jar'
        await run('push', args.helper, jar)
        if stop.done():
            return
        # Let ADB return the allocated port even when Stop arrives during this call.
        reverse = await run('reverse', 'tcp:0', f'tcp:{port}')
        if not re.fullmatch(r'\d+', reverse) or not 0 < int(reverse) <= 65535:
            raise CaptureError('ADB did not allocate a reverse port.')
        stack.push_async_callback(release_reverse, run, reverse, port)
        if stop.done():
            return
        guest = await asyncio.create_subprocess_exec(args.adb, '-t', transport, 'shell', '-T',
            'CLASSPATH='+jar, 'app_process', '/', 'dev.tapflow.uidump.InspectionGateway',
            args.package, uid, user, reverse, stdin=asyncio.subprocess.PIPE,
            stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.DEVNULL, limit=1024)
        ready = False
        async def release_guest():
            await stop_guest(guest, ready)
        stack.push_async_callback(release_guest)
        if stop.done():
            return
        guest.stdin.write(secret.encode() + b'\n')
        await guest.stdin.drain()
        announced = (await asyncio.wait_for(guest.stdout.readline(), 8)).strip()
        if not re.fullmatch(rb'READY [0-9]{1,5}', announced):
            raise CaptureError('Cannot start the Android QA proxy. Check the emulator proxy settings and UID lookup support.')
        ready = True
        if stop.done():
            return
        output.write(b'{"ready":true}\n')
        proxy.active = True
        await output.drain()
        disconnected = asyncio.create_task(guest.wait())
        overload = asyncio.create_task(sink.overloaded.wait())
        try:
            await asyncio.wait((disconnected, overload, stop), return_when=asyncio.FIRST_COMPLETED)
            if stop.done():
                return
            if sink.overloaded.is_set():
                raise CaptureError('Capture incomplete: the Android agent could not keep up with network traffic.')
            raise CaptureError('Android inspection gateway disconnected.')
        finally:
            disconnected.cancel()
            overload.cancel()
            await asyncio.gather(disconnected, overload, return_exceptions=True)


async def main(args):
    import json
    loop = asyncio.get_running_loop()
    transport, protocol = await loop.connect_write_pipe(asyncio.streams.FlowControlMixin, sys.stdout.buffer)
    output = asyncio.StreamWriter(transport, protocol, None, loop)
    stopped = asyncio.Event()
    loop.add_reader(sys.stdin.fileno(), stopped.set)
    for sig in (signal.SIGINT, signal.SIGTERM):
        loop.add_signal_handler(sig, stopped.set)
    exit_code = 0
    stop = asyncio.create_task(stopped.wait())
    try:
        await watch(args, output, stop)
    except (CaptureError, OSError, TimeoutError, ValueError) as exc:
        exit_code = 74 if isinstance(exc, RestoreError) else 0
        message = str(exc) if isinstance(exc, CaptureError) else 'Android inspection service unavailable.'
        if not output.is_closing():
            output.write(json.dumps({'error': message}).encode() + b'\n')
            await output.drain()
    finally:
        stop.cancel()
        await asyncio.gather(stop, return_exceptions=True)
        loop.remove_reader(sys.stdin.fileno())
        output.close()
    return exit_code


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    for name in ('serial', 'avd', 'package', 'adb', 'helper'):
        parser.add_argument('--' + name, required=True)
    sys.exit(asyncio.run(main(parser.parse_args())))

"""Local Simulator HTTP inspector. Run with the version pinned in setup-collector.sh."""
import asyncio
import ctypes
from contextlib import contextmanager
import fcntl
import json
import os
from pathlib import Path
import plistlib
import re
import signal
import socket as sockets
import stat
from http_inspection import HTTPRecorder

from mitmproxy import ctx, options
from mitmproxy.tools.dump import DumpMaster

PROC = ctypes.CDLL('/usr/lib/libproc.dylib')


def socket_owner(table, match):
    pid = None
    for line in table.splitlines():
        if line.startswith('p') and line[1:].isdigit():
            pid = int(line[1:])
        if line == 'n' + match:
            return pid
    return None


async def output(*argv):
    proc = await asyncio.create_subprocess_exec(*argv, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.DEVNULL)
    try:
        data, _ = await asyncio.wait_for(proc.communicate(), 2)
        return data.decode(errors='replace') if proc.returncode == 0 else ''
    finally:
        if proc.returncode is None:
            proc.kill()
            await proc.wait()


async def installed_app_image(udid, bundle):
    container, inventory = await asyncio.gather(
        output('/usr/bin/xcrun', 'simctl', 'get_app_container', udid, bundle, 'app'),
        output('/usr/bin/xcrun', 'simctl', 'list', 'devices', '--json'),
    )
    devices = json.loads(inventory)['devices']
    data = next((Path(device['dataPath']) for group in devices.values() for device in group
                 if device['udid'].lower() == udid.lower()), None)
    app = Path(container.strip())
    if data is None or not data.is_absolute() or not app.is_absolute():
        raise ValueError()
    app = app.resolve(strict=True)
    # Runtime apps share an image across simulators. Only a device-private installation
    # makes its canonical image path sufficient evidence of socket ownership.
    applications = data.resolve(strict=True) / 'Containers/Bundle/Application'
    if app.parent.parent != applications or app.suffix.lower() != '.app':
        raise ValueError()
    with (app / 'Info.plist').open('rb') as f:
        info = plistlib.load(f)
    executable = info['CFBundleExecutable']
    if info['CFBundleIdentifier'] != bundle or Path(executable).name != executable:
        raise ValueError()
    image = (app / executable).resolve(strict=True)
    if image.parent != app or not image.is_file():
        raise ValueError()
    return str(image)


class Inspector(HTTPRecorder):
    def __init__(self, socket):
        super().__init__()
        self.socket = socket
        self.watches = {}
        self.lookups = asyncio.Semaphore(8)

    async def running(self):
        self.server = await asyncio.start_unix_server(self.subscribe, sock=self.socket, limit=8192)

    async def subscribe(self, reader, writer):
        path = None
        try:
            req = json.loads(await asyncio.wait_for(reader.readline(), 5))
            udid, bundle = req['udid'], req['bundleId']
            if not re.fullmatch(r'[0-9a-fA-F-]{36}', udid) or not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9.-]{0,254}', bundle):
                raise ValueError()
            candidate = await installed_app_image(udid, bundle)
            if candidate != os.path.realpath(req['executablePath']) or candidate in self.watches:
                raise ValueError()
            path = candidate
            self.watches[path] = writer
            if req.get('ackReady') is True:
                self.ready_clients.add(writer)
                writer.write(b'{"ready":true}\n')
            await reader.read(1)
        except (KeyError, TypeError, OSError, ValueError, RuntimeError, plistlib.InvalidFileException):
            writer.write(b'{"error":"Cannot bind inspector to the selected installed app"}\n')
        finally:
            self.ready_clients.discard(writer)
            if path and self.watches.get(path) is writer:
                del self.watches[path]
                for cid, lease in list(self.connections.items()):
                    if lease is writer:
                        self.connections.pop(cid, None)
                        handler = ctx.master.addons.get('proxyserver').connections.get(cid)
                        if handler:
                            transport = handler.transports.get(handler.client)
                            if transport and transport.writer:
                                transport.writer.close()
            writer.close()

    async def client_connected(self, client):
        if not self.watches:
            return
        # A connection predating a replacement lease must never enter the new capture.
        watches_at_connect = self.watches.copy()
        host, port = client.sockname[:2]
        peer, source = client.peername[:2]
        async with self.lookups:
            table = await output('/usr/sbin/lsof', '-nP', '-a', '-iTCP:'+str(port), '-Fpn')
        pid = socket_owner(table, f'{peer}:{source}->{host}:{port}')
        if pid and self.watches:
            buf = ctypes.create_string_buffer(4096)
            if PROC.proc_pidpath(pid, buf, len(buf)) > 0:
                image = os.path.realpath(os.fsdecode(buf.value))
                writer = watches_at_connect.get(image)
                if writer and self.watches.get(image) is writer and not writer.is_closing():
                    self.connections[client.id] = writer


def require_private_directory(path):
    info = path.lstat()
    if not stat.S_ISDIR(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077:
        raise RuntimeError(f'Use a private, owner-only directory: {path}')


def private_file(path):
    fd = os.open(path, os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW | os.O_NONBLOCK, 0o600)
    info = os.fstat(fd)
    if (not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid()
            or info.st_mode & 0o077 or info.st_nlink != 1):
        os.close(fd)
        raise RuntimeError(f'Expected an owner-only regular file: {path}')
    return os.fdopen(fd, 'r+b')


def socket_identity(path):
    try:
        info = path.lstat()
    except FileNotFoundError:
        return None
    if not stat.S_ISSOCK(info.st_mode) or info.st_uid != os.getuid():
        raise RuntimeError(f'Refusing to replace unrecognized control path: {path}')
    return json.dumps([str(path), info.st_dev, info.st_ino]).encode()


@contextmanager
def collector_runtime(pki, socket):
    require_private_directory(pki)
    require_private_directory(socket.parent)
    if not socket.is_absolute():
        raise RuntimeError('Use an absolute control socket path')
    # Keep the lock inode across restarts. Its contents identify only the socket this collector bound.
    with private_file(pki / 'collector.lock') as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise RuntimeError('A collector is already running') from None
        identity = socket_identity(socket)
        if identity is not None:
            if identity != lock.read():
                raise RuntimeError(f'Refusing to replace unrecognized control socket: {socket}')
            with sockets.socket(sockets.AF_UNIX) as probe:
                probe.settimeout(0.5)
                try:
                    probe.connect(str(socket))
                except ConnectionRefusedError:
                    pass
                else:
                    raise RuntimeError(f'Control socket is still accepting connections: {socket}')
            socket.unlink()
        ca = (pki / 'ca.key').read_bytes() + (pki / 'ca.pem').read_bytes()
        conf = pki / 'collector-conf'
        conf.mkdir(mode=0o700, exist_ok=True)
        require_private_directory(conf)
        combined = conf / 'mitmproxy-ca.pem'
        # A single reserved path prevents SIGKILL from accumulating copies of the signing key.
        with private_file(combined) as pem:
            pem.seek(0)
            pem.truncate()
            pem.write(ca)
        try:
            with sockets.socket(sockets.AF_UNIX) as control:
                control.bind(str(socket))
                owned = socket_identity(socket)
                try:
                    os.chmod(socket, 0o600)
                    lock.seek(0)
                    lock.truncate()
                    lock.write(owned)
                    lock.flush()
                    os.fsync(lock.fileno())
                    yield conf, control
                finally:
                    if socket_identity(socket) == owned:
                        socket.unlink()
        finally:
            combined.unlink(missing_ok=True)


def create_master(conf, port):
    opts = options.Options(confdir=str(conf), listen_host='127.0.0.1', listen_port=port,
                           websocket=False, rawtcp=True)
    master = DumpMaster(opts, with_termlog=False, with_dumper=False)
    opts.update(connection_strategy='lazy', stream_large_bodies='8k', onboarding=False)
    if os.getenv('TAPFLOW_INSPECTION_UPSTREAM_CA'):
        opts.update(ssl_verify_upstream_trusted_ca=os.environ['TAPFLOW_INSPECTION_UPSTREAM_CA'])
    return master


async def main():
    os.umask(0o077)
    pki = Path.home() / '.tapflow/inspection-pki'
    socket = Path(os.environ.get('TAPFLOW_INSPECTION_SOCKET', str(pki / 'agent.sock')))
    with collector_runtime(pki, socket) as (conf, control):
        master = create_master(conf, int(os.getenv('TAPFLOW_INSPECTION_PORT', '49181')))
        addon = Inspector(control)
        master.addons.add(addon)
        for sig in (signal.SIGTERM, signal.SIGINT):
            asyncio.get_running_loop().add_signal_handler(sig, master.shutdown)
        try:
            await master.run()
        finally:
            if hasattr(addon, 'server'):
                # asyncio.run cancels active subscriptions on return. wait_closed would first
                # wait for each agent to disconnect, stranding a stopped collector and its lock.
                addon.server.close()


if __name__ == '__main__':
    asyncio.run(main())

"""Local Simulator HTTP inspector. Run with the version pinned in setup-collector.sh."""
import asyncio
import ctypes
from contextlib import contextmanager
import fcntl
from datetime import datetime, timezone
import json
import os
from pathlib import Path
import plistlib
import re
import signal
import socket as sockets
import stat
import zlib
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit

from mitmproxy import ctx, options
from mitmproxy.tools.dump import DumpMaster

LIMIT = 8192
SECRET = re.compile(r'authorization|cookie|password|passwd|secret|token|api[-_]?key|credential|signature|session', re.I)
PROC = ctypes.CDLL('/usr/lib/libproc.dylib')


def socket_owner(table, match):
    pid = None
    for line in table.splitlines():
        if line.startswith('p') and line[1:].isdigit():
            pid = int(line[1:])
        if line == 'n' + match:
            return pid
    return None


def public_headers(headers):
    return {k[:128]: '[redacted]' if SECRET.search(k) else v[:384]
            for k, v in list(headers.items())[:24] if k.lower() not in ('location', 'referer', 'referrer')}


def public_url(url):
    parts = urlsplit(url)
    if parts.query:
        query = urlencode([(k, '[redacted]' if SECRET.search(k) else v)
                           for k, v in parse_qsl(parts.query, keep_blank_values=True)])
    else:
        query = ''
    return urlunsplit((parts.scheme, parts.netloc.rsplit('@', 1)[-1], parts.path, query, ''))[:4096]


def redact_json(value):
    if isinstance(value, dict):
        return {k: '[redacted]' if SECRET.search(k) else redact_json(v) for k, v in value.items()}
    if isinstance(value, list):
        return [redact_json(v) for v in value]
    return value


def preview(message):
    raw = message.raw_content
    if raw == b'':
        return '', False
    if raw is None or len(raw) > LIMIT:
        return '', True
    media = message.headers.get('content-type', '').lower()
    coding = message.headers.get('content-encoding', 'identity').strip().lower()
    try:
        if coding in ('gzip', 'deflate'):
            window = zlib.MAX_WBITS + 16 if coding == 'gzip' else zlib.MAX_WBITS
            decoder = zlib.decompressobj(window)
            raw = decoder.decompress(raw, LIMIT + 1)
            if len(raw) > LIMIT or not decoder.eof or decoder.unused_data:
                return '', True
        elif coding != 'identity':
            return '', True
        if 'json' in media:
            body = json.dumps(redact_json(json.loads(raw)), ensure_ascii=False)
        elif 'application/x-www-form-urlencoded' in media:
            body = urlencode([(k, '[redacted]' if SECRET.search(k) else v) for k, v in parse_qsl(raw.decode(), keep_blank_values=True)])
        elif media.startswith('text/'):
            body = raw.decode()
        else:
            return '', bool(raw)
        return body[:LIMIT], len(body) > LIMIT
    except (ValueError, UnicodeError, RecursionError, zlib.error):
        return '', True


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


class Inspector:
    def __init__(self, socket):
        self.socket = socket
        self.watches = {}
        self.ready_clients = set()
        self.connections = {}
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

    def client_disconnected(self, client):
        self.connections.pop(client.id, None)

    def tls_clienthello(self, data):
        data.ignore_connection = data.context.client.id not in self.connections

    def requestheaders(self, flow):
        if flow.client_conn.id not in self.connections:
            flow.request.stream = True
        else:
            self.emit(flow, request_start=True)

    def responseheaders(self, flow):
        if flow.client_conn.id not in self.connections:
            flow.response.stream = True

    def tcp_message(self, flow):
        # The raw upgrade tunnel forwards the current chunk after this hook.
        del flow.messages[:-1]

    def emit(self, flow, request_start=False):
        writer = self.connections.get(flow.client_conn.id)
        if not writer or writer.is_closing():
            return
        if writer.transport.get_write_buffer_size() > 128 * 1024:
            writer.close()
            return
        req = flow.request
        entry = dict(id=flow.id, startedAt=datetime.fromtimestamp(req.timestamp_start, timezone.utc).isoformat(),
                     method=req.method[:32], url=public_url(req.pretty_url),
                     requestHeaders=public_headers(req.headers), responseHeaders={})
        if request_start and writer in self.ready_clients:
            entry['requestStart'] = True
        body, clipped = preview(req)
        entry['requestBody'] = body
        if flow.response:
            res = flow.response
            body, response_clipped = preview(res)
            entry.update(status=res.status_code, responseHeaders=public_headers(res.headers), responseBody=body)
            if res.timestamp_end:
                entry['durationMs'] = max(0, round((res.timestamp_end - req.timestamp_start)*1000))
            clipped |= response_clipped
        if flow.error:
            entry['error'] = 'Request failed'
        entry['truncated'] = clipped
        writer.write(json.dumps({'entry':entry}, ensure_ascii=False).encode() + b'\n')

    request = emit
    response = emit
    error = emit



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

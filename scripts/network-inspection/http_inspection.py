"""HTTP preview and TLS pass-through shared by the two emulator collectors."""
from datetime import datetime, timezone
import json
import re
import zlib
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit

LIMIT = 8192
SECRET = re.compile(r'authorization|cookie|password|passwd|secret|token|api[-_]?key|credential|signature|session', re.I)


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


class HTTPRecorder:
    def __init__(self):
        self.connections = {}
        self.ready_clients = set()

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

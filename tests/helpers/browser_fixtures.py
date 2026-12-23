"""Disposable loopback origin and deny-by-default HTTP proxy for browser tests."""
from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from threading import Thread
from urllib.parse import urlsplit
import io
import wave


def tone():
    buffer = io.BytesIO()
    with wave.open(buffer, 'wb') as audio:
        audio.setparams((1, 1, 8000, 0, 'NONE', 'not compressed'))
        audio.writeframes(bytes([110, 146]) * 4000)
    return buffer.getvalue()


MEDIA = tone()


class QuietHandler(BaseHTTPRequestHandler):
    def log_message(self, *_args):
        pass

    def respond(self, status, media_type, content, **headers):
        self.send_response(status)
        self.send_header('Content-Type', media_type)
        self.send_header('Content-Length', str(len(content)))
        for key, value in headers.items():
            self.send_header(key.replace('_', '-'), value)
        self.end_headers()
        try:
            self.wfile.write(content)
        except (BrokenPipeError, ConnectionResetError):
            pass


class Fixture(QuietHandler):
    def do_GET(self):
        route = urlsplit(self.path).path
        base = f'http://127.0.0.1:{self.server.server_port}'
        self.server.observed.append((route, self.headers.get('User-Agent', ''), bool(self.headers.get('Authorization'))))
        if route in ('/page', '/focus-blocked', '/focus-released'):
            self.respond(200, 'text/html', b'''<!doctype html><title>WebGrenade fixture</title>
                <body style="background:#226688"><input name="email">
                <video title="Synthetic media" src="/media.wav" preload="metadata" controls></video></body>''',
                         Set_Cookie='wg_fixture=synthetic; Path=/; SameSite=Lax')
        elif route == '/media.wav':
            self.respond(200, 'audio/wav', MEDIA, Accept_Ranges='none')
        elif route == '/rss':
            self.respond(200, 'application/rss+xml', f'''<?xml version="1.0"?>
                <rss version="2.0"><channel><title>Fixture RSS</title><link>{base}/page</link>
                <description>Test</description><item><title>Synthetic RSS item</title>
                <link>{base}/page</link><description>Fixture item</description></item></channel></rss>'''.encode())
        elif route == '/atom':
            self.respond(200, 'application/atom+xml', f'''<?xml version="1.0"?>
                <feed xmlns="http://www.w3.org/2005/Atom"><title>Fixture Atom</title>
                <id>{base}/atom</id><entry><title>Synthetic Atom item</title>
                <id>{base}/page</id><link href="{base}/page"/><summary>Fixture item</summary></entry></feed>'''.encode())
        elif route == '/provider':
            self.respond(200, 'application/json', b'{"url":"https://example.invalid/fixture"}')
        elif route == '/invalid':
            self.respond(200, 'application/json', b'{incomplete')
        elif route == '/limited':
            self.respond(429, 'text/plain', b'rate limited', Retry_After='1')
        elif route == '/redirect':
            self.respond(302, 'text/plain', b'', Location='/provider')
        elif route == '/oversized':
            self.respond(200, 'text/plain', b'x' * (2 * 1024 * 1024))
        elif route == '/delay':
            if not self.server.stopping.wait(timeout=2):
                self.respond(200, 'text/plain', b'delayed')
        elif route == '/observe':
            ua = any(name == '/page' and 'Firefox/122.0' in agent for name, agent, *_ in self.server.observed)
            self.respond(200, 'text/plain', b'yes' if ua else b'no')
        else:
            self.respond(404, 'text/plain', b'unknown fixture')


class DeniedProxy(QuietHandler):
    def deny(self):
        destination = urlsplit(self.path).hostname if self.command != 'CONNECT' else self.path.split(':', 1)[0]
        self.server.observed.append(destination)
        self.respond(403, 'text/plain', b'Fixture proxy denies external traffic')

    do_GET = do_POST = do_HEAD = do_CONNECT = deny


@contextmanager
def serve(handler):
    from threading import Event

    with ThreadingHTTPServer(('127.0.0.1', 0), handler) as server:
        server.observed = []
        server.stopping = Event()
        thread = Thread(target=server.serve_forever, kwargs={'poll_interval': 0.05}, daemon=True)
        thread.start()
        try:
            yield server
        finally:
            server.stopping.set()
            server.shutdown()
            thread.join()

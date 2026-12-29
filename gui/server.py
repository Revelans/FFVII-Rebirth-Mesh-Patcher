"""
server.py -- the private web server the window looks at.

The interface is a set of web pages, and this hands them out together with
everything they ask for. It is not a website: it listens on this computer only,
on a port picked at random, and every address starts with a secret made up when
the app starts. A page in the user's ordinary browser that guessed the port
would still get nothing.

    /<secret>/              the pages in gui/web
    /<secret>/api/<name>    one function each, registered in desk.py
    /<secret>/api/events    a stream that tells the page what just happened
"""

import http.server
import json
import mimetypes
import os
import queue
import secrets
import socket
import threading
import urllib.parse

WEB = os.path.join(os.path.dirname(os.path.abspath(__file__)), "web")

TYPES = {".js": "text/javascript", ".css": "text/css", ".html": "text/html",
         ".woff2": "font/woff2", ".svg": "image/svg+xml", ".png": "image/png",
         ".webp": "image/webp", ".json": "application/json"}

# Text from inside a mod ends up on the page. The page never treats it as
# markup, and this makes sure the browser would not run it if it ever did.
POLICY = ("default-src 'self'; img-src 'self' blob: data:; "
          "style-src 'self' 'unsafe-inline'; connect-src 'self'; "
          "script-src 'self' 'nonce-{nonce}'; object-src 'none'; "
          "base-uri 'none'; form-action 'none'; frame-ancestors 'none'")


class Problem(Exception):
    """Something to tell the user in plain words, not a fault in the app."""

    def __init__(self, message, status=400):
        super().__init__(message)
        self.status = status


class Raw:
    """A reply that is not JSON."""

    def __init__(self, data, kind="application/octet-stream", keep=False):
        self.data, self.kind, self.keep = data, kind, keep


class Events:
    """Everybody listening, each with a queue of its own."""

    def __init__(self):
        self.lock = threading.Lock()
        self.queues = set()

    def send(self, kind, **data):
        line = json.dumps(dict(data, kind=kind)).encode()
        with self.lock:
            for q in self.queues:
                q.put(line)

    def join(self):
        q = queue.Queue()
        with self.lock:
            self.queues.add(q)
        return q

    def leave(self, q):
        with self.lock:
            self.queues.discard(q)


class Server(http.server.ThreadingHTTPServer):
    daemon_threads = True
    # How many connections may wait to be picked up. The page opens a handful
    # at once, and with the usual 5 Windows turned one away now and then: one
    # missing script, and the window stayed black.
    request_queue_size = 128

    def __init__(self, port=0):
        super().__init__(("127.0.0.1", port), Handler)
        self.secret = secrets.token_urlsafe(24)
        self.nonce = secrets.token_urlsafe(16)
        self.events = Events()
        self.get, self.post = {}, {}
        self.ready = threading.Event()  # set once those two are filled in
        self.files = {}
        for d, _subs, fs in os.walk(WEB):
            for f in fs:
                p = os.path.join(d, f)
                self.files[os.path.relpath(p, WEB).replace(os.sep, "/")] = p
        self.closing = False

    @property
    def address(self):
        return f"http://127.0.0.1:{self.server_port}"

    @property
    def url(self):
        return f"{self.address}/{self.secret}/"

    def handle_error(self, request, client_address):
        pass            # the page went away mid-reply; nobody is left to tell

    def start(self):
        threading.Thread(target=self.serve_forever, daemon=True,
                         kwargs=dict(poll_interval=0.2)).start()
        return self


class Handler(http.server.BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    server_version, sys_version = "MeshPatcher", ""

    def setup(self):
        super().setup()
        self.connection.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)

    def log_message(self, *_):
        pass

    def reply(self, status, data, kind="application/json", headers=()):
        self.send_response(status)
        self.send_header("Content-Type", kind)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("Cross-Origin-Resource-Policy", "same-origin")
        for k, v in headers:
            self.send_header(k, v)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(data)

    def refuse(self, status, message):
        self.reply(status, json.dumps(dict(error=message)).encode())

    def route(self):
        """The part of the address after the secret, or None. A request that
        names another host is a trick (DNS rebinding), whatever it knows."""
        host = self.headers.get("Host", "")
        port = self.server.server_port
        if host not in (f"127.0.0.1:{port}", f"localhost:{port}"):
            return None
        path, _, query = self.path.partition("?")
        parts = path.split("/", 2)
        if len(parts) != 3 or not secrets.compare_digest(
                parts[1].encode(), self.server.secret.encode()):
            return None
        self.query = {k: v[-1] for k, v in
                      urllib.parse.parse_qs(query, True).items()}
        return urllib.parse.unquote(parts[2])

    def do_GET(self):
        where = self.route()
        if where is None:
            return self.refuse(404, "nothing here")
        if where == "api/events":
            return self.stream()
        if where.startswith("api/"):
            return self.call(self.server.get, where[4:], self.query)
        return self.static(where or "index.html")

    do_HEAD = do_GET

    def do_POST(self):
        size = int(self.headers.get("Content-Length") or 0)
        body = self.rfile.read(size) if 0 < size < 64 << 20 else b""
        where = self.route()
        origin = self.headers.get("Origin")
        ours = (f"http://127.0.0.1:{self.server.server_port}",
                f"http://localhost:{self.server.server_port}")
        if where is None or origin is not None and origin not in ours:
            return self.refuse(404, "nothing here")
        if not where.startswith("api/"):
            return self.refuse(404, "nothing here")
        if self.headers.get("Content-Type", "").startswith("application/json"):
            try:
                args = json.loads(body or b"{}")
            except ValueError:
                return self.refuse(400, "that was not valid JSON")
            if not isinstance(args, dict):
                return self.refuse(400, "that was not valid JSON")
        else:
            args = dict(self.query, body=body)
        return self.call(self.server.post, where[4:], args)

    def call(self, table, name, args):
        # The page is there before the tools behind it have been loaded.
        self.server.ready.wait(60)
        fn = table.get(name)
        if fn is None:
            return self.refuse(404, "nothing here")
        try:
            got = fn(args)
        except Problem as ex:
            return self.refuse(ex.status, str(ex))
        except Exception as ex:
            return self.refuse(500, f"{type(ex).__name__}: {ex}")
        if isinstance(got, Raw):
            keep = ("private, max-age=31536000, immutable" if got.keep
                    else "no-store")
            return self.reply(200, got.data, got.kind,
                              [("Cache-Control", keep)])
        return self.reply(200, json.dumps(got if got is not None else {},
                                          ensure_ascii=False).encode(),
                          headers=[("Cache-Control", "no-store")])

    def static(self, name):
        path = self.server.files.get(name)
        if path is None:
            return self.refuse(404, "nothing here")
        with open(path, "rb") as f:
            data = f.read()
        kind = (TYPES.get(os.path.splitext(name)[1].lower())
                or mimetypes.guess_type(name)[0] or "application/octet-stream")
        headers = [("Cache-Control", "no-cache")]
        if name == "index.html":
            # All scripts at once, rather than each when another asks for it.
            ahead = "".join(f'<link rel="modulepreload" href="{f}">'
                            for f in self.server.files if f.endswith(".js")
                            and not f.endswith("worker.js"))
            data = data.replace(b"{{ahead}}", ahead.encode())
            data = data.replace(b"{{nonce}}", self.server.nonce.encode())
            headers.append(("Content-Security-Policy",
                            POLICY.format(nonce=self.server.nonce)))
        self.reply(200, data, kind, headers)

    def stream(self):
        q = self.server.events.join()
        try:
            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream")
            self.send_header("Cache-Control", "no-store")
            self.send_header("Connection", "close")
            self.end_headers()
            self.wfile.write(b": hello\n\n")
            self.wfile.flush()
            while not self.server.closing:
                try:
                    line = b"data: " + q.get(timeout=10) + b"\n\n"
                except queue.Empty:
                    line = b": still here\n\n"
                self.wfile.write(line)
                self.wfile.flush()
        except OSError:
            pass
        finally:
            self.server.events.leave(q)
            self.close_connection = True

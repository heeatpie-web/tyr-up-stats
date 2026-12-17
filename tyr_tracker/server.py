"""Local dashboard: a small read-only web server on this PC, plus its window."""
import json
import os
import shutil
import subprocess
import sys
import threading
import webbrowser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

from . import analytics, importer
from .store import Store

WEB = Path(__file__).resolve().parent / "web"
FILES = {"/": ("index.html", "text/html"), "/app.js": ("app.js", "text/javascript"),
         "/style.css": ("style.css", "text/css")}
PORT = 47610


def answer(store, path, query, saved=None):
    """Data for one API path, or None if there is no such thing."""
    me, first = store.me(), lambda key: (query.get(key) or [""])[0]
    if path == "/api/overview":
        return {**analytics.overview(store.db, me), "known": me is not None,
                "replay_count": importer.replay_count_setting(saved)}
    if path == "/api/builds":
        return analytics.builds(store.db, first("tank"))
    if path == "/api/deaths":
        return analytics.death_map(store.db, me, first("map"))
    if path == "/api/match":
        return analytics.match(store.db, me, first("id"))
    return None


def make_server(db_path, port=PORT, saved=None):
    class Handler(BaseHTTPRequestHandler):
        def do_GET(self):
            # Other websites must not be able to read this through the browser.
            if self.headers.get("Host") not in (f"127.0.0.1:{self.server.server_port}",
                                                f"localhost:{self.server.server_port}"):
                return self.reply(403, b"", "text/plain")
            url = urlsplit(self.path)
            if url.path in FILES:
                name, kind = FILES[url.path]
                return self.reply(200, (WEB / name).read_bytes(), kind)
            store = Store(db_path)
            try:
                data = answer(store, url.path, parse_qs(url.query), saved)
            finally:
                store.close()
            self.reply(200 if data is not None else 404, json.dumps(data).encode(), "application/json")

        def reply(self, status, body, kind):
            self.send_response(status)
            self.send_header("Content-Type", f"{kind}; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.send_header("X-Content-Type-Options", "nosniff")
            self.send_header("Content-Security-Policy", "default-src 'self'; style-src 'self' 'unsafe-inline'")
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, *args):
            pass

    return ThreadingHTTPServer(("127.0.0.1", port), Handler)


def find_edge():
    roots = [os.environ.get(k, "") for k in ("ProgramFiles(x86)", "ProgramFiles", "LOCALAPPDATA")]
    paths = [Path(r) / "Microsoft/Edge/Application/msedge.exe" for r in roots if r]
    return next((str(p) for p in paths if p.exists()), shutil.which("msedge"))


def run(data_dir, saved, window=True, watch=True):
    """Serve until the window closes. Importing runs in its own low-priority
    process, so decoding never slows the dashboard or the game."""
    server = make_server(data_dir / "tyr.db", saved=saved)
    url = f"http://127.0.0.1:{server.server_port}/"
    watcher = None
    if watch:
        watcher = subprocess.Popen(
            [sys.executable, "-m", "tyr_tracker", "--data", str(data_dir), "--saved", str(saved), "watch"],
            cwd=Path(__file__).resolve().parent.parent, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
            creationflags=getattr(subprocess, "BELOW_NORMAL_PRIORITY_CLASS", 0) | getattr(subprocess, "CREATE_NO_WINDOW", 0))
    try:
        edge = find_edge() if window else None
        if edge:
            threading.Thread(target=server.serve_forever, daemon=True).start()
            subprocess.run([edge, f"--app={url}", f"--user-data-dir={(data_dir / 'window').resolve()}",
                            "--no-first-run", "--window-size=1440,960"])
        else:
            print(f"Dashboard: {url}  (Ctrl+C to stop)", flush=True)
            if window:
                webbrowser.open(url)
            server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
        if watcher:
            watcher.terminate()

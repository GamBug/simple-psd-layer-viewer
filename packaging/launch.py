#!/usr/bin/env python3
"""Ubuntu launcher for Simple PSD Layer Viewer (Image Workbench).

Serves the built web app from a tiny local server (127.0.0.1 only) and opens
it in a browser app window. Files handed over by the file manager (`%F`) are
exposed to the page through unguessable-token symlinks in an "inbox"
directory, e.g. `/?open=<token>` -> GET `/__open__/<token>`.

The server is started once and reused by later launches; it stays running
(localhost only) so double-clicking another .psd reuses it instantly. It is
stopped explicitly with `--stop` (the uninstaller does that).

Usage:
  simple-psd-layer-viewer [file.psd ...]   # what the .desktop Exec calls
  simple-psd-layer-viewer --dry-run file.psd
  simple-psd-layer-viewer --stop
"""
import argparse
import json
import os
import re
import secrets
import shlex
import shutil
import signal
import subprocess
import sys
import time
import urllib.parse
import urllib.request
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

APP_ID = "simple-psd-layer-viewer"
PORTS = range(18765, 18785)
TOKEN_RE = re.compile(r"^[A-Za-z0-9_-]+$")


def data_home() -> Path:
    xdg = os.environ.get("XDG_DATA_HOME")
    return (Path(xdg) if xdg else Path.home() / ".local" / "share") / APP_ID


def cache_home() -> Path:
    xdg = os.environ.get("XDG_CACHE_HOME")
    return (Path(xdg) if xdg else Path.home() / ".cache") / APP_ID


def inbox_dir() -> Path:
    return cache_home() / "open"


def resolve_dist() -> Path:
    env = os.environ.get("PSD_VIEWER_DIST")
    candidates = []
    if env:
        candidates.append(Path(env))
    candidates.append(data_home() / "dist")  # installed layout
    # Repo layout: this file at <repo>/packaging/launch.py -> <repo>/dist
    candidates.append(Path(__file__).resolve().parent.parent / "dist")
    for candidate in candidates:
        if (candidate / "index.html").is_file():
            return candidate
    return candidates[-1]


class Handler(SimpleHTTPRequestHandler):
    # Set on the server instance before serve_forever().
    inbox: Path

    def do_GET(self):  # noqa: N802 - http.server API name
        parsed = urllib.parse.urlparse(self.path)
        if parsed.path == "/__health__":
            self._send_json(200, {"app": APP_ID, "status": "ok"})
        elif parsed.path.startswith("/__open__/"):
            self._serve_open(parsed.path[len("/__open__/"):])
        else:
            super().do_GET()

    def _serve_open(self, raw_token: str) -> None:
        token = urllib.parse.unquote(raw_token)
        link = self.server.inbox / token if TOKEN_RE.match(token) else None
        target = link.resolve() if link is not None and link.is_symlink() else None
        if target is None or not target.is_file():
            self._send_json(404, {"error": "unknown or expired token"})
            return
        data = target.read_bytes()
        name = target.name
        self.send_response(200)
        self.send_header("Content-Type", "image/vnd.adobe.photoshop")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Content-Disposition",
                         "attachment; filename*=UTF-8''" + urllib.parse.quote(name))
        # Percent-encoded so any (Unicode) filename survives an HTTP header.
        self.send_header("X-Filename", urllib.parse.quote(name))
        self.end_headers()
        self.wfile.write(data)

    def _send_json(self, status: int, payload: dict) -> None:
        body = json.dumps(payload).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def end_headers(self):
        path = urllib.parse.urlparse(self.path).path
        if path in ("/", "/index.html"):
            self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def log_message(self, fmt, *args):  # keep the log file quiet by default
        if os.environ.get("PSD_VIEWER_DEBUG"):
            super().log_message(fmt, *args)


def serve(port: int, dist: Path) -> None:
    inbox = inbox_dir()
    inbox.mkdir(parents=True, exist_ok=True)
    handler = partial(Handler, directory=str(dist))
    server = ThreadingHTTPServer(("127.0.0.1", port), handler)
    server.daemon_threads = True
    server.inbox = inbox
    cache_home().mkdir(parents=True, exist_ok=True)
    state = {"port": port, "pid": os.getpid(), "dist": str(dist)}
    (cache_home() / "server.json").write_text(json.dumps(state), encoding="utf-8")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


def health(port: int) -> bool:
    try:
        with urllib.request.urlopen(
            f"http://127.0.0.1:{port}/__health__", timeout=0.4
        ) as res:
            return json.loads(res.read()).get("app") == APP_ID
    except Exception:
        return False


def ensure_server(dist: Path) -> int:
    for port in PORTS:
        if health(port):
            return port
    log_path = cache_home() / "server.log"
    log_path.parent.mkdir(parents=True, exist_ok=True)
    for port in PORTS:
        with open(log_path, "ab") as log:
            proc = subprocess.Popen(
                [sys.executable, str(Path(__file__).resolve()), "--serve",
                 "--port", str(port)],
                stdout=log, stderr=subprocess.STDOUT,
                start_new_session=True, close_fds=True,
            )
        for _ in range(50):
            if health(port):
                return port
            if proc.poll() is not None:
                break
            time.sleep(0.1)
    raise SystemExit(
        f"Không khởi động được máy chủ cục bộ (cổng {PORTS.start}–{PORTS.stop - 1} đều bận). "
        f"Xem log: {log_path}")


def register_file(path: Path) -> str:
    inbox = inbox_dir()
    inbox.mkdir(parents=True, exist_ok=True)
    prune_old_tokens(inbox)
    token = secrets.token_urlsafe(16)
    (inbox / token).symlink_to(path.resolve())
    return token


def prune_old_tokens(inbox: Path) -> None:
    cutoff = time.time() - 7 * 24 * 3600
    for link in inbox.iterdir():
        try:
            if link.is_symlink() and link.lstat().st_mtime < cutoff:
                link.unlink()
        except OSError:
            pass


def browser_command(url: str) -> list:
    env_browser = os.environ.get("BROWSER", "").strip()
    if env_browser:
        parts = shlex.split(env_browser)
        if any("%s" in part for part in parts):
            return [part.replace("%s", url) for part in parts]
        return parts + [url]
    for exe in ("chromium", "chromium-browser", "google-chrome", "google-chrome-stable"):
        found = shutil.which(exe)
        if found:
            return [found, "--no-first-run", f"--app={url}"]
    firefox = shutil.which("firefox")
    if firefox:
        return [firefox, "--new-tab", url]
    return ["xdg-open", url]


def stop_server() -> int:
    state_file = cache_home() / "server.json"
    if not state_file.is_file():
        print("Không có server.json; không có máy chủ cục bộ nào để dừng (hoặc nó đã dừng).")
        return 0
    try:
        pid = int(json.loads(state_file.read_text(encoding="utf-8"))["pid"])
        os.kill(pid, signal.SIGTERM)
        print(f"Đã dừng máy chủ cục bộ (PID {pid}).")
    except (OSError, KeyError, ValueError, json.JSONDecodeError) as err:
        print(f"Không dừng được máy chủ: {err}")
    state_file.unlink(missing_ok=True)
    return 0


def notify(title: str, message: str) -> None:
    notifier = shutil.which("notify-send")
    if notifier:
        subprocess.Popen([notifier, title, message],
                         stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(prog=APP_ID, description=__doc__.splitlines()[0])
    parser.add_argument("files", nargs="*", help=".psd files to open")
    parser.add_argument("--serve", action="store_true", help=argparse.SUPPRESS)
    parser.add_argument("--port", type=int, help=argparse.SUPPRESS)
    parser.add_argument("--dry-run", action="store_true",
                        help="Print the URL(s) that would be opened, without launching a browser")
    parser.add_argument("--stop", action="store_true", help="Stop the local server")
    args = parser.parse_args(argv)

    if args.stop:
        return stop_server()
    if args.serve:
        serve(args.port or PORTS.start, resolve_dist())
        return 0

    dist = resolve_dist()
    if not (dist / "index.html").is_file():
        msg = (f"Chưa có bản build tại {dist}. "
               "Chạy `npm run build` (hoặc cài lại bằng packaging/install.sh).")
        print(msg, file=sys.stderr)
        notify("Image Workbench", msg)
        return 2

    port = ensure_server(dist)
    urls = []
    for name in args.files:
        path = Path(name)
        if not path.is_file():
            print(f"Bỏ qua file không tồn tại: {name}", file=sys.stderr)
            continue
        urls.append(f"http://127.0.0.1:{port}/?open={register_file(path)}")
    if not urls:
        urls = [f"http://127.0.0.1:{port}/"]

    if args.dry_run:
        print("\n".join(urls))
        return 0
    for url in urls:
        subprocess.Popen(browser_command(url), stdout=subprocess.DEVNULL,
                         stderr=subprocess.DEVNULL, start_new_session=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

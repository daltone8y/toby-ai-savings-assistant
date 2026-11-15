#!/usr/bin/env python3
"""Static file server for the Toby production build.

Why this exists instead of `python3 -m http.server`:

* Chrome ignores a web app manifest that is not served with a JSON MIME type.
  The stdlib mapping for `.webmanifest` comes from `/etc/mime.types`, which
  Alpine images do not ship, so the type is registered explicitly here.
* `sw.js` and `config.js` must not be cached, otherwise a new deploy (or new
  runtime configuration) is never picked up by an already-installed PWA.
* Extensionless paths fall back to `index.html` so client-side routes survive
  a reload or a direct visit.

Usage: SERVE_ROOT=/path/to/dist PORT=3000 python3 scripts/serve.py
Defaults to the current working directory, which is /app inside the image.
"""

import mimetypes
import os
import posixpath
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import unquote, urlsplit

ROOT = os.path.abspath(os.environ.get("SERVE_ROOT") or os.getcwd())

mimetypes.add_type("application/manifest+json", ".webmanifest")
mimetypes.add_type("text/javascript", ".js")
mimetypes.add_type("text/javascript", ".mjs")
mimetypes.add_type("application/json", ".json")
mimetypes.add_type("image/png", ".png")
mimetypes.add_type("image/svg+xml", ".svg")
mimetypes.add_type("image/x-icon", ".ico")
mimetypes.add_type("font/woff2", ".woff2")

# Files that must always be revalidated by the browser.
NO_STORE = frozenset({"/sw.js", "/config.js", "/manifest.webmanifest"})


class TobyHandler(SimpleHTTPRequestHandler):
    """Serves the built SPA with PWA-correct headers."""

    server_version = "TobyStatic/1.0"

    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=ROOT, **kwargs)

    def end_headers(self):
        path = urlsplit(self.path).path
        if path in NO_STORE:
            self.send_header("Cache-Control", "no-cache, no-store, must-revalidate")
            self.send_header("Pragma", "no-cache")
        elif path == "/" or path.endswith(".html"):
            # Revalidate the app shell so a new deploy (including its manifest
            # link) reaches browsers that cached an older index.html.
            self.send_header("Cache-Control", "no-cache")
        if path == "/sw.js":
            self.send_header("Service-Worker-Allowed", "/")
        self.send_header("X-Content-Type-Options", "nosniff")
        super().end_headers()

    def send_head(self):
        path = unquote(urlsplit(self.path).path)
        if not os.path.exists(self.translate_path(self.path)):
            # No file on disk: send the SPA shell for extensionless routes only,
            # so a missing asset still reports a real 404.
            if "." not in posixpath.basename(path):
                self.path = "/index.html"
        return super().send_head()

    def list_directory(self, path):  # noqa: ARG002 - signature from stdlib
        """Directory listings are never useful for a built SPA."""
        self.send_error(404, "File not found")
        return None


def main():
    port = int(os.environ.get("PORT", "3000"))
    server = ThreadingHTTPServer(("0.0.0.0", port), TobyHandler)
    server.daemon_threads = True
    print(f"Toby static server on 0.0.0.0:{port} (root {ROOT})", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()

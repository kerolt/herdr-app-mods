"""Local loopback bridge for previewing and editing Draw.io files in embed.diagrams.net.

Supports .drawio, .dio, .drawio.xml, .drawio.svg, and .drawio.png on both local
and SSH remote machines (via `hc exec`). Changes made in the official draw.io web
editor are atomically written back to disk on Save and AutoSave.
"""
import base64
import html
import http.server
import json
import os
from pathlib import Path
import secrets
import subprocess
import sys
import tempfile
import time
from urllib.parse import parse_qs, urlsplit

# Exit after 20 minutes without any request (open browser tabs ping every 4 minutes).
IDLE = 20 * 60
MAX_BYTES = 20 * 1024 * 1024
BLANK_XML = (
    '<mxfile host="Herdr"><diagram id="page-1" name="Page-1">'
    '<mxGraphModel dx="1000" dy="700" grid="1" gridSize="10" guides="1" tooltips="1" '
    'connect="1" arrows="1" fold="1" page="1" pageScale="1" pageWidth="1169" pageHeight="827">'
    '<root><mxCell id="0"/><mxCell id="1" parent="0"/></root>'
    '</mxGraphModel></diagram></mxfile>\n'
)


def file_kind(path):
    low = os.path.basename(path).lower()
    if low.endswith(".drawio.png"):
        return "png"
    if low.endswith(".drawio.svg"):
        return "svg"
    return "xml"


def read_target_bytes(path, machine):
    if machine:
        proc = subprocess.run(
            ["hc", "exec", "--on", machine, "--timeout", "10", "--",
             "sh", "-c", '[ -f "$1" ] && cat -- "$1" || true', "drawio-read", path],
            stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=14,
        )
        if proc.returncode != 0:
            raise RuntimeError(proc.stderr.decode("utf-8", errors="replace").strip() or "Remote read failed")
        return proc.stdout
    p = Path(path)
    return p.read_bytes() if p.exists() else b""


def write_target_bytes(path, machine, data):
    if len(data) > MAX_BYTES:
        raise ValueError("Diagram exceeds 20 MiB save limit")
    if machine:
        proc = subprocess.run(
            ["hc", "exec", "--on", machine, "--timeout", "15", "--",
             "sh", "-c", 'tmp="$1.herdr.$$" && cat > "$tmp" && mv -f "$tmp" "$1"', "drawio-save", path],
            input=data, stderr=subprocess.PIPE, timeout=18,
        )
        if proc.returncode != 0:
            raise RuntimeError(proc.stderr.decode("utf-8", errors="replace").strip() or "Remote write failed")
        return
    p = Path(path)
    p.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(prefix=".drawio-save-", dir=str(p.parent))
    try:
        with os.fdopen(fd, "wb") as fh:
            fh.write(data)
        os.replace(tmp, str(p))
    except Exception:
        try:
            os.unlink(tmp)
        except OSError:
            pass
        raise


def build_page(name, full_path, machine, theme, kind):
    safe_name = html.escape(name)
    safe_title = html.escape(f"{name} — draw.io (Herdr)")
    safe_loc = html.escape(f"{machine}:{full_path}" if machine else full_path)
    ui = "dark" if theme == "dark" else "kennedy"
    dark_param = "&dark=1" if theme == "dark" else "&dark=0"
    bg = "#1e1e1e" if theme == "dark" else "#f8fafc"
    return f"""<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>{safe_title}</title>
<style>
  html, body {{ margin: 0; padding: 0; width: 100%; height: 100%; overflow: hidden; background: {bg}; font-family: system-ui, -apple-system, sans-serif; }}
  iframe {{ border: 0; width: 100%; height: 100%; display: block; }}
  #toast {{ position: fixed; bottom: 14px; right: 16px; max-width: 360px; background: rgba(15,23,42,.92); color: #e2e8f0; border: 1px solid #334155; padding: 7px 12px; border-radius: 7px; font-size: 12px; opacity: 0; transition: opacity .18s; pointer-events: none; z-index: 9999; box-shadow: 0 6px 20px rgba(0,0,0,.35); }}
  #toast.show {{ opacity: 1; }}
  #toast.err {{ border-color: #ef4444; color: #fecaca; }}
</style>
</head>
<body>
<iframe id="editor" title="{safe_loc}" src="https://embed.diagrams.net/?embed=1&proto=json&spin=1&libraries=1&modified=unsavedChanges&ui={ui}{dark_param}"></iframe>
<div id="toast"></div>
<script>
const frame = document.getElementById("editor");
const toast = document.getElementById("toast");
const kind = {json.dumps(kind)};
const fileName = {json.dumps(name)};
let toastTimer = null;
let pendingManualSave = false;
let saving = false;
let queuedPayload = null;

function showToast(msg, isError = false) {{
  toast.textContent = msg;
  toast.classList.toggle("err", isError);
  toast.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove("show"), isError ? 4500 : 1800);
}}

function postToEditor(obj) {{
  frame.contentWindow.postMessage(JSON.stringify(obj), "*");
}}

function decodeDataUrlUtf8(dataUrl) {{
  const comma = dataUrl.indexOf(",");
  if (comma < 0) return dataUrl;
  const meta = dataUrl.slice(0, comma);
  const body = dataUrl.slice(comma + 1);
  if (meta.includes(";base64")) {{
    const bin = atob(body);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new TextDecoder("utf-8").decode(bytes);
  }}
  return decodeURIComponent(body);
}}

async function loadDoc() {{
  const res = await fetch("/api/file", {{ cache: "no-store" }});
  if (!res.ok) throw new Error((await res.text()) || "Load failed");
  return res.text();
}}

async function flushSave(payload, manual) {{
  if (saving) {{
    queuedPayload = {{ payload, manual: manual || queuedPayload?.manual }};
    return;
  }}
  saving = true;
  try {{
    const res = await fetch("/api/file", {{
      method: "POST",
      headers: {{ "Content-Type": "text/plain; charset=utf-8" }},
      body: payload,
    }});
    if (!res.ok) throw new Error((await res.text()) || `HTTP ${{res.status}}`);
    postToEditor({{ action: "status", message: "Saved", modified: false }});
    if (manual) showToast(`Saved ${{fileName}}`);
  }} catch (e) {{
    showToast(`Save failed: ${{e.message}}`, true);
  }} finally {{
    saving = false;
    if (queuedPayload) {{
      const next = queuedPayload;
      queuedPayload = null;
      flushSave(next.payload, next.manual);
    }}
  }}
}}

// Keep local bridge alive while this browser tab remains open.
setInterval(() => {{ fetch("/api/ping", {{ method: "POST" }}).catch(() => {{}}); }}, 4 * 60 * 1000);

window.addEventListener("message", async (evt) => {{
  if (evt.source !== frame.contentWindow || typeof evt.data !== "string") return;
  let msg;
  try {{ msg = JSON.parse(evt.data); }} catch {{ return; }}

  if (msg.event === "init") {{
    try {{
      const xml = await loadDoc();
      postToEditor({{ action: "load", autosave: 1, title: fileName, xml }});
    }} catch (e) {{
      showToast(`Load failed: ${{e.message}}`, true);
    }}
  }} else if (msg.event === "save" || msg.event === "autosave") {{
    const manual = msg.event === "save";
    if (kind === "svg" || kind === "png") {{
      pendingManualSave = pendingManualSave || manual;
      postToEditor({{
        action: "export",
        format: kind === "png" ? "xmlpng" : "xmlsvg",
        spinKey: manual ? "saving" : undefined,
      }});
    }} else if (typeof msg.xml === "string") {{
      flushSave(msg.xml, manual);
    }}
  }} else if (msg.event === "export" && typeof msg.data === "string") {{
    const manual = pendingManualSave;
    pendingManualSave = false;
    const payload = kind === "svg" ? decodeDataUrlUtf8(msg.data) : msg.data;
    flushSave(payload, manual);
  }} else if (msg.event === "exit") {{
    window.close();
  }}
}});
</script>
</body>
</html>
"""


class BridgeServer(http.server.ThreadingHTTPServer):
    allow_reuse_address = True

    def __init__(self, path, machine, theme):
        super().__init__(("127.0.0.1", 0), BridgeHandler)
        self.target_path = path
        self.machine = machine or None
        self.theme = theme
        self.kind = file_kind(path)
        self.host = f"127.0.0.1:{self.server_port}"
        self.cookie = f"herdr_drawio_{self.server_port}"
        self.token = secrets.token_urlsafe(24)
        self.last = time.monotonic()
        self.url = f"http://{self.host}/?__herdr_drawio={self.token}"


class BridgeHandler(http.server.BaseHTTPRequestHandler):
    def log_message(self, *_args):
        pass

    def _authorized(self):
        parts = urlsplit(self.path)
        cookies = (c.strip() for c in self.headers.get("Cookie", "").split(";"))
        ticket = parse_qs(parts.query).get("__herdr_drawio") == [self.server.token]
        allowed = f"{self.server.cookie}={self.server.token}" in cookies
        if self.headers.get("Host") != self.server.host or not (ticket or allowed):
            self.send_error(404)
            return None, False
        self.server.last = time.monotonic()
        return parts.path, ticket

    def do_GET(self):
        route, ticket = self._authorized()
        if route is None:
            return
        if route == "/":
            name = os.path.basename(self.server.target_path)
            body = build_page(
                name, self.server.target_path, self.server.machine, self.server.theme, self.server.kind
            ).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.send_header("X-Content-Type-Options", "nosniff")
            if ticket:
                self.send_header(
                    "Set-Cookie",
                    f"{self.server.cookie}={self.server.token}; Path=/; HttpOnly; SameSite=Strict",
                )
            self.end_headers()
            self.wfile.write(body)
            return

        if route == "/api/file":
            try:
                raw = read_target_bytes(self.server.target_path, self.server.machine)
                if self.server.kind == "png":
                    text = (
                        "data:image/png;base64," + base64.b64encode(raw).decode("ascii")
                        if raw else BLANK_XML
                    )
                else:
                    decoded = raw.decode("utf-8", errors="replace")
                    text = decoded if decoded.strip() else BLANK_XML
                data = text.encode("utf-8")
            except Exception as err:
                msg = str(err).encode("utf-8")
                self.send_response(500)
                self.send_header("Content-Type", "text/plain; charset=utf-8")
                self.send_header("Content-Length", str(len(msg)))
                self.end_headers()
                self.wfile.write(msg)
                return
            self.send_response(200)
            self.send_header("Content-Type", "text/plain; charset=utf-8")
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(data)
            return

        self.send_error(404)

    def do_POST(self):
        route, _ = self._authorized()
        if route is None:
            return
        if route == "/api/ping":
            self.send_response(204)
            self.end_headers()
            return
        if route != "/api/file":
            self.send_error(404)
            return
        length = int(self.headers.get("Content-Length", "0"))
        if length < 0 or length > MAX_BYTES * 2:
            self.send_error(413)
            return
        raw_body = self.rfile.read(length)
        try:
            if self.server.kind == "png":
                text = raw_body.decode("utf-8")
                prefix = "data:image/png;base64,"
                if not text.startswith(prefix):
                    raise ValueError("Expected PNG data URL")
                out_bytes = base64.b64decode(text[len(prefix):])
            else:
                out_bytes = raw_body
            write_target_bytes(self.server.target_path, self.server.machine, out_bytes)
        except Exception as err:
            msg = str(err).encode("utf-8")
            self.send_response(500)
            self.send_header("Content-Type", "text/plain; charset=utf-8")
            self.send_header("Content-Length", str(len(msg)))
            self.end_headers()
            self.wfile.write(msg)
            return
        self.send_response(204)
        self.end_headers()


def serve(path, machine, theme):
    with BridgeServer(path, machine, theme) as server:
        print(server.url, flush=True)
        sys.stdout.close()
        server.timeout = 15
        while time.monotonic() - server.last < IDLE:
            server.handle_request()


def browser(path, machine, theme="dark"):
    with subprocess.Popen(
        [sys.executable, __file__, "serve", path, machine, theme],
        stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
        start_new_session=True, text=True,
    ) as proc:
        url = proc.stdout.readline().strip()
        if not url:
            raise RuntimeError("Could not start the Draw.io bridge server.")
        print(url, flush=True)
        os._exit(0)


if __name__ == "__main__":
    try:
        {"browser": browser, "serve": serve}[sys.argv[1]](*sys.argv[2:])
    except Exception as error:
        print(str(error), file=sys.stderr)
        sys.exit(1)

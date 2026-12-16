#!/usr/bin/env python3
"""DriveJuke durable browser regression probe (plan 984f27ab, step 4 / architect item 10).

Spawns its OWN loopback mock Google + app server child, mints a session over
host-side HTTP only (never navigates the browser to accounts.google.com),
intercepts media at the browser route layer with a valid embedded MP4
fixture (Range-aware), and records nine legs of browser evidence as
persisted JSON. Exit 0 iff every green assertion passes AND the final
gate passes (leak scan, all children torn down, sandbox removed, zero
page-bootstrap errors — evaluated after teardown, before the JSON write),
else 1 (2 only for a missing python-playwright / browser binary:
BLOCKED_BY_ENV).

Prerequisite: run `npm run build` first. This harness records
dist/drivejuke.js sha256 and never builds or deletes dist itself.
Loopback only; dummy credentials only; cookie/secret VALUES are never
recorded (names and shapes only). No fixed sleeps except bounded
condition polls (<=5000 ms) and one stability-settle window in leg 4.
"""
from __future__ import annotations

import argparse
import base64
import hashlib
import http.client
import json
import os
import re
import secrets
import shutil
import signal
import socket
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

# Valid decodable tiny MP4 (H.264, from the prior audit fixture; decoded once
# at startup, length + sha256 recorded, bytes never printed). The mockGoogle
# i%251 filler bytes are NEVER used for decode assertions.
FIXTURE_MP4_B64 = (
    "AAAAIGZ0eXBpc29tAAACAGlzb21pc28yYXZjMW1wNDEAAAAIZnJlZQAAaoJtZGF0AAACrgYF//+q"
    "3EXpvebZSLeWLNgg2SPu73gyNjQgLSBjb3JlIDE2NSByMzIyMiBiMzU2MDVhIC0gSC4yNjQvTVBF"
    "Ry00IEFWQyBjb2RlYyAtIENvcHlsZWZ0IDIwMDMtMjAyNSAtIGh0dHA6Ly93d3cudmlkZW9sYW4u"
    "b3JnL3gyNjQuaHRtbCAtIG9wdGlvbnM6IGNhYmFjPTEgcmVmPTMgZGVibG9jaz0xOjA6MCBhbmFs"
    "eXNlPTB4MzoweDExMyBtZT1oZXggc3VibWU9NyBwc3k9MSBwc3lfcmQ9MS4wMDowLjAwIG1peGVk"
    "X3JlZj0xIG1lX3JhbmdlPTE2IGNocm9tYV9tZT0xIHRyZWxsaXM9MSA4eDhkY3Q9MSBjcW09MCBk"
    "ZWFkem9uZT0yMSwxMSBmYXN0X3Bza2lwPTEgY2hyb21hX3FwX29mZnNldD0tMiB0aHJlYWRzPTYg"
    "bG9va2FoZWFkX3RocmVhZHM9MSBzbGljZWRfdGhyZWFkcz0wIG5yPTAgZGVjaW1hdGU9MSBpbnRl"
    "cmxhY2VkPTAgYmx1cmF5X2NvbXBhdD0wIGNvbnN0cmFpbmVkX2ludHJhPTAgYmZyYW1lcz0zIGJf"
    "cHlyYW1pZD0yIGJfYWRhcHQ9MSBiX2JpYXM9MCBkaXJlY3Q9MSB3ZWlnaHRiPTEgb3Blbl9nb3A9"
    "MCB3ZWlnaHRwPTIga2V5aW50PTI1MCBrZXlpbnRfbWluPTEyIHNjZW5lY3V0PTQwIGludHJhX3Jl"
    "ZnJlc2g9MCByY19sb29rYWhlYWQ9NDAgcmM9Y3JmIG1idHJlZT0xIGNyZj0yMy4wIHFjb21wPTAu"
    "NjAgcXBtaW49MCBxcG1heD02OSBxcHN0ZXA9NCBpcF9yYXRpbz0xLjQwIGFxPTE6MS4wMACAAAAA"
    "OmWIhAAR//73iB8yy2+catdyEeetLq0fUO5GcV6kvf4gAhHyNo1+s9B83ToEdAAAOQG2AVspks3j"
    "S4EAAAANQZokbEEf/rUqgABCwN4CAExhdmM2My4yNC4xMDAAAkyrWqDpAVGc9n1pRLObWtLLXHMi"
    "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"
    "AQAAAAEAAAACAAAABAAAAAEAAAAEAAAAAwAAAAEAAAAFAAAABAAAAAEAAAAGAAAAAwAAAAEAAAAH"
    "AAAABAAAAAEAAAAJAAAAAwAAAAEAAAAKAAAABAAAAAEAAAALAAAAAwAAAAEAAAAMAAAABAAAAAEA"
    "AAAOAAAAAwAAAAEAAAAPAAAABAAAAAEAAAAQAAAAAwAAAAEAAAARAAAABAAAAAEAAAATAAAAAwAA"
    "AAEAAAAUAAAABAAAAAEAAAAVAAAAAwAAAAEAAAAWAAAABAAAAAEAAAAXAAAAAwAAAAEAAAAYAAAA"
    "BAAAAAEAAAAaAAAAAwAAAAEAAAAbAAAABAAAAAEAAAAcAAAAAwAAAAEAAAAdAAAABAAAAAEAAAAf"
    "AAAAAwAAAAEAAAAgAAAABAAAAAEAAAAhAAAAAwAAAAEAAAAiAAAABAAAAAEAAAAjAAAACwAAAAEA"
    "AAIgc3RzegAAAAAAAAAAAAAAgwAAAMYAAABXAAAAiAAAAFoAAABpAAAAeQAAAJsAAAC4AAAAxwAA"
    "AMQAAADFAAAAxQAAAMcAAADJAAAAwwAAAMUAAADFAAAAwwAAAMcAAADQAAAAugAAAMMAAADLAAAA"
    "0QAAANcAAADSAAAA1AAAAN4AAADfAAAA2wAAAOIAAADRAAAA4wAAAM8AAADSAAAA0gAAAMMAAADG"
    "AAAAxwAAAMYAAADLAAAA0AAAANIAAADJAAAAvwAAAMIAAADIAAAAzwAAAMUAAADIAAAAxwAAAMYA"
    "AADRAAAAxwAAAMQAAADDAAAAyAAAAM0AAADIAAAAxQAAANAAAADKAAAAxAAAANEAAAC2AAAAxwAA"
    "AM0AAADMAAAAwQAAAM8AAADJAAAAyAAAAMgAAADUAAAAuQAAAMkAAADFAAAAygAAAMgAAADIAAAA"
    "zAAAALkAAADKAAAA0AAAAMsAAADCAAAAwAAAANMAAADHAAAAywAAAMIAAADFAAAAyQAAAMsAAADO"
    "AAAAwAAAAMcAAADUAAAAvgAAANEAAADMAAAA0AAAAMcAAADIAAAAxwAAAMsAAADBAAAAxwAAAMcA"
    "AADGAAAAzgAAAMwAAADBAAAAvwAAANUAAADHAAAAygAAAMIAAADNAAAAvwAAAM4AAADPAAAAzQAA"
    "AMoAAADEAAAAvgAAAMYAAADPAAAAyQAAASUAAADLAAAAnHN0Y28AAAAAAAAAIwAAAzEAAAQEAAAF"
    "swAACFMAAAq4AAAN3wAAEDsAABNgAAAWxQAAGWwAABzeAAAfUgAAIocAACXAAAAoJgAAK00AAC3A"
    "AAAw7wAANB8AADZ6AAA5ugAAPCIAAD9KAABBsQAAROcAAEgWAABKdwAATasAAFAcAABTVgAAVoQA"
    "AFjgAABcFwAAXoEAAGGmAAAAGnNncGQBAAAAcm9sbAAAAAIAAAAB//8AAAAcc2JncAAAAAByb2xs"
    "AAAAAQAAAIMAAAABAAAAYnVkdGEAAABabWV0YQAAAAAAAAAhaGRscgAAAAAAAAAAbWRpcmFwcGwA"
    "AAAAAAAAAAAAAAAtaWxzdAAAACWpdG9vAAAAHWRhdGEAAAABAAAAAExhdmY2My4xNi4xMDA="
)

ROOT_DEFAULT = Path(__file__).resolve().parent.parent
POLL_TIMEOUT_MS = 5000
POLL_INTERVAL_S = 0.05
HEALTH_BUDGET_MS = 10000
UNSUPPORTED_MP3_TEXT = "unsupported media: this container or codec is not supported"
DESKTOP = {"width": 1280, "height": 800}
MOBILE = {"width": 375, "height": 667}

PLAY_COUNTER_INIT = """
window.__djPlayAttempts = 0;
(() => {
  const orig = HTMLMediaElement.prototype.play;
  HTMLMediaElement.prototype.play = function () {
    window.__djPlayAttempts += 1;
    return orig.apply(this, arguments);
  };
})();
"""

JS_STATUS = """() => {
  const el = document.querySelector('#app > div[role="status"]') || document.querySelector('[role="status"]');
  return el ? (el.textContent || "") : null;
}"""

JS_PANEL = """() => {
  const p = document.querySelector('[aria-live="polite"]');
  if (!p) return {present: false, rows: [], aria_current_text: null, aria_current_value: null, text: null};
  const btns = [...p.querySelectorAll('button')];
  const cur = btns.find((b) => b.getAttribute('aria-current') === 'true');
  return {present: true, rows: btns.map((b) => b.textContent),
    aria_current_text: cur ? cur.textContent : null,
    aria_current_value: cur ? cur.getAttribute('aria-current') : null,
    text: p.textContent};
}"""

JS_PLAYER_BOX = """() => {
  const box = document.querySelector('.player');
  if (!box) return {present: false, height: null, width: null};
  const r = box.getBoundingClientRect();
  return {present: true, height: r.height, width: r.width};
}"""

JS_VIDEO = """() => {
  const v = document.querySelector('.player video') || document.querySelector('video');
  if (!v) return {present: false};
  let pathname = null;
  try { pathname = new URL(v.src, location.href).pathname; } catch { pathname = v.getAttribute('src'); }
  return {present: true, paused: v.paused, currentTime: v.currentTime, readyState: v.readyState,
    duration: Number.isFinite(v.duration) ? v.duration : null, src_pathname: pathname,
    error_code: v.error ? v.error.code : null};
}"""

JS_BAR = """() => {
  const btns = [...document.querySelectorAll('button')];
  const find = (txt, label) => btns.find((b) => (b.textContent || '').trim() === txt || b.getAttribute('aria-label') === label) || null;
  const prev = find('Previous', 'Previous track');
  const next = find('Next', 'Next track');
  const np = document.querySelector('.now-playing');
  return {bar_present: !!document.querySelector('.player-bar'),
    prev_present: !!prev, next_present: !!next,
    prev_text: prev ? (prev.textContent || '').trim() : null,
    next_text: next ? (next.textContent || '').trim() : null,
    prev_aria_label: prev ? prev.getAttribute('aria-label') : null,
    next_aria_label: next ? next.getAttribute('aria-label') : null,
    now_playing_present: !!np, now_playing_text: np ? (np.textContent || '') : null};
}"""

JS_BROWSE_BUTTONS = """() => [...document.querySelectorAll('button[data-kind], button[data-crumb]')].map((b) => {
  const r = b.getBoundingClientRect();
  return {text: (b.textContent || '').trim().slice(0, 80),
    kind: b.getAttribute('data-kind') || 'crumb',
    data_id: b.getAttribute('data-id'),
    height: r.height, width: r.width};
})"""

JS_BAR_BUTTONS = """() => [...document.querySelectorAll('.player-bar button')].map((b) => {
  const r = b.getBoundingClientRect();
  const cs = getComputedStyle(b);
  return {text: (b.textContent || '').trim().slice(0, 80),
    aria_label: b.getAttribute('aria-label'),
    height: r.height, width: r.width,
    visible: r.height > 0 && r.width > 0 && cs.display !== 'none' && cs.visibility !== 'hidden'};
})"""

JS_MEDIA_ROWS = """() => [...document.querySelectorAll('button[data-kind="media"]')].map((b) => ({
  text: (b.textContent || '').trim(), data_id: b.getAttribute('data-id')}))"""

JS_ACTIVE_ELEMENT = """() => {
  const el = document.activeElement;
  if (!el) return {tag: null, text: null, aria_current: null, class_name: null, is_body: null, is_now_playing: false, is_panel_button: false};
  return {tag: el.tagName, text: (el.textContent || '').trim().slice(0, 120),
    aria_current: el.getAttribute ? el.getAttribute('aria-current') : null,
    class_name: el.className ? String(el.className) : null,
    is_body: el.tagName === 'BODY',
    is_now_playing: !!(el.classList && el.classList.contains('now-playing')),
    is_panel_button: !!(el.closest && el.closest('[aria-live="polite"]'))};
}"""

MEDIA_PATH_RE = re.compile(r"^/api/files/([^/]+)$")
SECRET_COOKIE_RE = re.compile(r"(dp_session|dp_state|dp_pkce)=[^;\s\"']+")


def free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def scrub(text: str, secret_values: list[str]) -> str:
    out = text
    for v in secret_values:
        if v:
            out = out.replace(v, "<redacted-value>")
    return SECRET_COOKIE_RE.sub(lambda m: f"{m.group(1)}=<redacted-value>", out)


def poll_until(fn, timeout_ms: int = POLL_TIMEOUT_MS, interval_s: float = POLL_INTERVAL_S):
    deadline = time.monotonic() + timeout_ms / 1000.0
    last = None
    while True:
        try:
            last = fn()
            if last:
                return last, True
        except Exception:
            last = None
        if time.monotonic() >= deadline:
            return last, False
        time.sleep(interval_s)


def range_response(range_header, data: bytes):
    """Mirror scripts/mockGoogle.mjs serveMedia semantics on the fixture bytes."""
    total = len(data)
    base_headers = {"Content-Type": "video/mp4", "Accept-Ranges": "bytes"}
    if not range_header:
        return 200, {**base_headers, "Content-Length": str(total)}, data
    m = re.fullmatch(r"bytes=(\d*)-(\d*)", range_header.strip())
    start, end = -1, -1
    if m and (m.group(1) != "" or m.group(2) != ""):
        if m.group(1) != "":
            start = int(m.group(1))
            end = int(m.group(2)) if m.group(2) != "" else total - 1
        else:
            start = max(0, total - int(m.group(2)))
            end = total - 1
    if start < 0 or start > end or start >= total or (m and m.group(2) == "" and m.group(1) == ""):
        return 416, {**base_headers, "Content-Range": f"bytes */{total}", "Content-Length": "0"}, b""
    end = min(end, total - 1)
    body = data[start:end + 1]
    return 206, {**base_headers, "Content-Range": f"bytes {start}-{end}/{total}",
                 "Content-Length": str(len(body))}, body


def install_route(ctx, base: str, fixture: bytes, intercepted: list) -> None:
    pattern = re.compile(r"^http://localhost:\d+/api/files/([^/?]+)(?:\?.*)?$")

    def handler(route, request) -> None:
        match = pattern.match(request.url or "")
        if not match or request.method != "GET":
            route.continue_()
            return
        file_id = urllib.parse.unquote(match.group(1))
        range_header = None
        try:
            range_header = request.headers.get("range")
        except Exception:
            range_header = None
        status, headers, body = range_response(range_header, fixture)
        intercepted.append({"id": file_id, "range_present": bool(range_header),
                            "status_returned": status})
        route.fulfill(status=status, headers=headers, body=body)

    ctx.route(pattern, handler)  # registration aligned with handler pattern (incl. optional query)


def terminate_proc(proc, label: str, record: dict) -> None:
    if proc is None:
        record[label] = {"present": False, "torn_down": True}
        return
    exited = proc.poll() is not None
    signal_sent = None
    if not exited:
        signal_sent = "SIGTERM"
        try:
            proc.send_signal(signal.SIGTERM)
        except Exception:
            pass
        try:
            proc.wait(timeout=2)
        except subprocess.TimeoutExpired:
            signal_sent = "SIGTERM->SIGKILL"
            try:
                proc.kill()
            except Exception:
                pass
            try:
                proc.wait(timeout=5)
            except Exception:
                pass
    record[label] = {"present": True, "signal_sent": signal_sent,
                     "exit_code": proc.poll(), "torn_down": proc.poll() is not None}


def mint_session(port: int):
    """Host-side HTTP only, mirroring tests/e2e.test.ts login roundtrip."""
    info = {"login_status": None, "callback_status": None,
            "cookie_names_received": [], "session_cookie_present": False,
            "redirect_uri_matches_derived": False,
            "derived_redirect_uri": f"http://localhost:{port}/api/auth/callback"}
    secrets_seen: list[str] = []

    def cookie_map(resp) -> dict:
        out = {}
        for name, value in resp.getheaders():
            if name.lower() == "set-cookie":
                pair = value.split(";", 1)[0]
                if "=" in pair:
                    k, v = pair.split("=", 1)
                    out[k.strip()] = v.strip()
        return out

    conn = http.client.HTTPConnection("localhost", port, timeout=10)
    conn.request("GET", "/api/auth/login")
    resp = conn.getresponse()
    resp.read()
    info["login_status"] = resp.status
    cookies = cookie_map(resp)
    info["cookie_names_received"] += sorted(cookies.keys())
    location = resp.getheader("location") or ""
    conn.close()
    query = urllib.parse.parse_qs(urllib.parse.urlsplit(location).query)
    state = (query.get("state") or [""])[0]
    info["redirect_uri_matches_derived"] = (
        (query.get("redirect_uri") or [""])[0] == info["derived_redirect_uri"])
    for v in cookies.values():
        if v:
            secrets_seen.append(v)
    if state:
        secrets_seen.append(state)
    cookie_header = "; ".join(f"{k}={cookies.get(k, '')}" for k in ("dp_state", "dp_pkce") if cookies.get(k))
    conn = http.client.HTTPConnection("localhost", port, timeout=10)
    cb_path = "/api/auth/callback?" + urllib.parse.urlencode({"state": state, "code": "mock-code"})
    conn.request("GET", cb_path, headers={"Cookie": cookie_header})
    cb = conn.getresponse()
    cb.read()
    info["callback_status"] = cb.status
    cb_cookies = cookie_map(cb)
    info["cookie_names_received"] += sorted(cb_cookies.keys())
    conn.close()
    session = cb_cookies.get("dp_session", "")
    if session:
        secrets_seen.append(session)
    info["session_cookie_present"] = bool(session)
    info["cookie_names_received"] = sorted(set(info["cookie_names_received"]))
    return session, info, secrets_seen


def find_chromium():
    """Return (executable_path_or_None, mode). None => playwright default pinned binary."""
    override = os.environ.get("DJ_BROWSER_EXECUTABLE", "")
    if override and Path(override).exists():
        return override, "DJ_BROWSER_EXECUTABLE env override"
    try:
        from playwright.sync_api import sync_playwright
        with sync_playwright() as p:
            default_path = p.chromium.executable_path
        if default_path and Path(default_path).exists():
            return None, "playwright-pinned default"
    except Exception:
        pass
    cache = Path.home() / ".cache" / "ms-playwright"
    candidates = []
    for pat in ("chromium-*/chrome-linux64/chrome", "chromium-*/chrome-linux/chrome",
                "chromium_headless_shell-*/chrome-headless-shell-linux64/chrome-headless-shell",
                "chromium_headless_shell-*/chrome-linux64/chrome-headless-shell"):
        candidates += list(cache.glob(pat))
    existing = [c for c in candidates if c.is_file()]

    def version_key(p: Path):
        m = re.search(r"-(\d+)", p.parts[-3] if len(p.parts) >= 3 else str(p))
        return int(m.group(1)) if m else 0

    if existing:
        existing.sort(key=lambda p: (version_key(p), str(p)), reverse=True)
        return str(existing[0]), "fallback newest installed ms-playwright cache binary"
    return "", "none-found"


def request_shape(raw_url: str):
    try:
        parts = urllib.parse.urlsplit(raw_url)
    except Exception:
        return {"path": "<unparseable>", "query_keys": []}
    pairs = urllib.parse.parse_qsl(parts.query, keep_blank_values=True)
    shape = {"path": parts.path, "query_keys": sorted({k for k, _ in pairs})}
    for k, v in pairs:
        if k == "q":
            shape["q"] = v
    return shape


class PageRec:
    def __init__(self, ctx, page, label):
        self.ctx = ctx
        self.page = page
        self.label = label
        self.pageerrors: list[str] = []
        self.requests: list[str] = []
        self.bootstrap_error = None


def main() -> int:
    parser = argparse.ArgumentParser(description="DriveJuke player browser probe (RED/GREEN regression harness)")
    parser.add_argument("--root", default=str(ROOT_DEFAULT), help="repo root (default: parent of scripts/)")
    parser.add_argument("--out", default="", help="JSON output path (default: /tmp/dj-browser-regression/probe-<utc>.json)")
    args = parser.parse_args()

    root = Path(args.root).resolve()
    started = time.monotonic()
    stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    out_path = Path(args.out) if args.out else Path("/tmp/dj-browser-regression") / f"probe-{stamp}.json"
    out_path.parent.mkdir(parents=True, exist_ok=True)

    report: dict = {
        "schema": "drivejuke-player-browser-probe/v1",
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "harness": {"path": "scripts/player-browser-probe.py", "root": str(root)},
        "host": {"browser_base": "http://localhost:<port>/ (never 127.0.0.1 for browser/cookies)",
                 "server_bind_shape": "127.0.0.1 (server/index.ts loopback bind)"},
        "legs": {},
        "errors": [],
    }
    secret_values: list[str] = []
    sandbox = ""
    browser = None
    server_proc = None
    mock_proc = None
    server_log_path = None
    mock_log_path = None
    exit_code = 1
    blocked_env_reason = ""

    # --- fixture (decoded once) ---
    try:
        fixture = base64.b64decode(FIXTURE_MP4_B64, validate=True)
    except Exception as exc:  # pragma: no cover - embedded constant is authored valid
        fixture = b""
        report["errors"].append({"stage": "fixture-decode", "error": type(exc).__name__})
    report["fixture"] = {
        "source": "FIXTURE_MP4_B64 embedded constant, decoded once at startup; bytes never printed",
        "length": len(fixture),
        "sha256": hashlib.sha256(fixture).hexdigest() if fixture else None,
    }

    # --- bundle (recorded, never built by this harness) ---
    bundle_path = root / "dist" / "drivejuke.js"
    if bundle_path.is_file():
        blob = bundle_path.read_bytes()
        report["bundle"] = {"path": "dist/drivejuke.js", "present": True,
                            "size_bytes": len(blob), "sha256": hashlib.sha256(blob).hexdigest()}
    else:
        report["bundle"] = {"path": "dist/drivejuke.js", "present": False,
                            "size_bytes": None, "sha256": None,
                            "note": "absent before run; harness does not build (run npm run build first)"}

    # --- python-playwright / browser availability (never silent skip) ---
    sync_playwright = None
    exe_path, exe_mode = "", "unresolved"
    try:
        from playwright.sync_api import sync_playwright as _sp
        sync_playwright = _sp
        import importlib.metadata as _md
        try:
            pw_version = _md.version("playwright")
        except Exception:
            pw_version = "unknown"
        exe_path, exe_mode = find_chromium()
        if exe_path == "":
            blocked_env_reason = "python playwright is installed but no Chromium binary was found (playwright-pinned default missing and ms-playwright cache empty)"
    except ImportError as exc:
        blocked_env_reason = f"python-playwright is absent (ImportError: {exc}); install python playwright and its Chromium binary, then re-run"
    report["harness"]["playwright"] = {
        "imported": sync_playwright is not None,
        "version": pw_version if sync_playwright is not None else None,
        "chromium_executable": exe_path if exe_path else None,
        "chromium_mode": exe_mode,
        "python_version": sys.version.split()[0],
    }

    intercepted: list[dict] = []
    all_recs: list[PageRec] = []

    def write_report(final_exit: int) -> None:
        report["exit_code"] = final_exit
        report["duration_ms"] = round((time.monotonic() - started) * 1000)
        raw = json.dumps(report, indent=2, ensure_ascii=False)
        leaks_found = [v for v in secret_values if v and v in raw]
        report["secrets"] = {
            "cookie_or_key_values_recorded": False,
            "names_only": True,
            "leak_scan_passed": len(leaks_found) == 0,
            "scrubbed_fields": ["cookie values", "DP_SESSION_KEY/DRIVEJUKE_TOKEN_KEY value",
                                  "dp_state/dp_pkce state values"],
        }
        final = json.dumps(report, indent=2, ensure_ascii=False)
        for v in secret_values:
            if v and v in final:
                final = final.replace(v, "<redacted-value>")
        final = SECRET_COOKIE_RE.sub(lambda m: f"{m.group(1)}=<redacted-value>", final)
        out_path.write_text(final + "\n", encoding="utf-8")

    if blocked_env_reason:
        report["status"] = "BLOCKED_BY_ENV"
        report["blocked_reason"] = blocked_env_reason
        report["teardown"] = {"browser_closed": True, "server": {"present": False, "torn_down": True},
                              "mock": {"present": False, "torn_down": True}, "sandbox_removed": True}
        write_report(2)
        print(f"BLOCKED_BY_ENV: {blocked_env_reason}")
        print(f"json: {out_path}")
        return 2

    if not report["bundle"]["present"]:
        report["status"] = "PRECONDITION_MISSING_DIST"
        report["errors"].append({"stage": "precondition",
                                   "error": "dist/drivejuke.js absent; run npm run build before this harness (harness never builds)"})
        report["teardown"] = {"browser_closed": True, "server": {"present": False, "torn_down": True},
                              "mock": {"present": False, "torn_down": True}, "sandbox_removed": True}
        write_report(1)
        print("PRECONDITION_MISSING_DIST: dist/drivejuke.js absent; run npm run build first")
        print(f"json: {out_path}")
        return 1

    sandbox = tempfile.mkdtemp(prefix="dj-probe-")
    sandbox_path = Path(sandbox)

    try:
        # --- ephemeral mock launcher (sandbox-local /tmp file importing the OWNED repo mock) ---
        mock_uri = (root / "scripts" / "mockGoogle.mjs").as_uri()
        launcher = sandbox_path / "mock-launcher.mjs"
        port_file = sandbox_path / "mock.port.json"
        launcher.write_text(
            f"import {{ startMockGoogle }} from {json.dumps(mock_uri)};\n"
            "import { writeFileSync } from 'node:fs';\n"
            "const h = await startMockGoogle();\n"
            f"writeFileSync({json.dumps(str(port_file))}, JSON.stringify({{port: h.port, baseUrl: h.baseUrl}}));\n"
            "setInterval(() => {}, 1000);\n",
            encoding="utf-8")
        mock_log_path = sandbox_path / "mock.log"
        with open(mock_log_path, "wb") as logfh:
            mock_kwargs = dict(cwd=sandbox, stdout=logfh, stderr=subprocess.STDOUT)
            mock_proc = subprocess.Popen(["node", str(launcher)], **mock_kwargs)
        mock_info = None

        def _mock_ready():
            nonlocal mock_info
            if port_file.is_file():
                try:
                    mock_info = json.loads(port_file.read_text(encoding="utf-8"))
                    return mock_info
                except Exception:
                    return None
            return None

        got_mock, mock_ok = poll_until(_mock_ready, timeout_ms=HEALTH_BUDGET_MS)
        if not mock_ok or mock_info is None:
            raise RuntimeError(f"mock did not publish a port within {HEALTH_BUDGET_MS} ms (exit={mock_proc.poll() if mock_proc else '?'})")
        mock_base = mock_info["baseUrl"]
        report["mock"] = {
            "source": "scripts/mockGoogle.mjs startMockGoogle (127.0.0.1:0) via ephemeral sandbox launcher importing it by file URI and publishing the port to a port-file; inspected: exports startMockGoogle only (no standalone main), so a launcher is required",
            "port": mock_info["port"],
            "base_url_shape": "http://127.0.0.1:<mock-port>",
            "deviation": None,
            "deviation_reason": "none: repo mock root serves >=2 mp4 media rows (movie.mp4 + hostile-name mp4) and 1 mp3 row (song.mp3); see row names recorded per leg. Ephemeral enriched mock therefore unnecessary.",
        }

        # --- app server child (own process, free port, dummy env, sandbox cwd) ---
        key_b64 = base64.b64encode(secrets.token_bytes(32)).decode("ascii")
        secret_values.append(key_b64)
        server_log_path = sandbox_path / "server.log"

        def start_server(port: int):
            env = dict(os.environ)
            env.pop("PUBLIC_ORIGIN", None)  # deterministic localhost dev origin; e2e parity
            env.update({
                "PORT": str(port),
                "GOOGLE_API_BASE": mock_base,
                "DP_SESSION_KEY": key_b64,
                "DRIVEJUKE_TOKEN_KEY": key_b64,
                "GOOGLE_CLIENT_ID": "e2e-client-id",
                "GOOGLE_CLIENT_SECRET": "e2e-client-secret",
                "OWNER_EMAIL": "e2e@localhost.test",
            })
            logfh = open(server_log_path, "ab")
            proc = subprocess.Popen(
                ["node", "--env-file-if-exists=.env", str(root / "server" / "index.ts")],
                cwd=sandbox, env=env, stdout=logfh, stderr=subprocess.STDOUT)
            base = f"http://localhost:{port}"
            deadline = time.monotonic() + HEALTH_BUDGET_MS / 1000.0
            healthy = False
            while time.monotonic() < deadline:
                if proc.poll() is not None:
                    break
                try:
                    with urllib.request.urlopen(f"{base}/healthz", timeout=2) as r:
                        if r.status == 200:
                            r.read()
                            healthy = True
                            break
                except Exception:
                    pass
                time.sleep(0.05)
            return proc, base, healthy

        attempts = []
        port = base_port = free_port()
        server_proc, base, healthy = start_server(port)
        attempts.append({"port": port, "healthz_ok": healthy,
                         "early_exit_code": server_proc.poll() if server_proc else None})
        if not healthy:
            # retry once on a fresh port (early-exit health failure)
            terminate_proc(server_proc, "server", {})
            server_proc = None
            port = free_port()
            server_proc, base, healthy = start_server(port)
            attempts.append({"port": port, "healthz_ok": healthy,
                             "early_exit_code": server_proc.poll() if server_proc else None})
        report["server"] = {
            "port": port,
            "base_url": base,
            "spawn": ["node", "--env-file-if-exists=.env", "<root>/server/index.ts"],
            "cwd": "mkdtemp sandbox under /tmp (no repo .env read; .data stays outside repo)",
            "attempts": attempts,
            "healthz_ok": healthy,
            "env_keys": ["PORT", "GOOGLE_API_BASE", "DP_SESSION_KEY", "DRIVEJUKE_TOKEN_KEY",
                         "GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "OWNER_EMAIL"],
            "key_shape": "one per-run random 32-byte base64 key shared by DP_SESSION_KEY and DRIVEJUKE_TOKEN_KEY; value never printed or recorded",
            "derived_redirect_uri": f"http://localhost:{port}/api/auth/callback",
        }
        if not healthy:
            raise RuntimeError("server /healthz not ready within budget on both attempts")

        # --- cookie mint (host-side HTTP only) ---
        session, mint_info, mint_secrets = mint_session(port)
        secret_values.extend([s for s in mint_secrets if s])
        report["cookie_mint"] = mint_info
        if not session:
            raise RuntimeError("cookie mint failed: dp_session not issued")

        with sync_playwright() as pw:
            launch_kwargs = {"headless": True,
                             "args": ["--no-sandbox", "--disable-dev-shm-usage",
                                      "--autoplay-policy=no-user-gesture-required"]}
            if exe_path:
                launch_kwargs["executable_path"] = exe_path
            browser = pw.chromium.launch(**launch_kwargs)

            def new_page(label: str, viewport) -> PageRec:
                ctx = browser.new_context(viewport=viewport)
                ctx.add_cookies([{"name": "dp_session", "value": session,
                                  "url": base + "/", "httpOnly": True}])
                ctx.add_init_script(PLAY_COUNTER_INIT)
                install_route(ctx, base, fixture, intercepted)
                page = ctx.new_page()
                rec = PageRec(ctx, page, label)
                rec.pageerrors = []
                page.on("pageerror", lambda e, r=rec: r.pageerrors.append(str(e)[:500]))
                page.on("request", lambda r, rec=rec: rec.requests.append(r.url))
                all_recs.append(rec)
                try:
                    page.goto(base + "/", wait_until="domcontentloaded", timeout=10000)
                    page.wait_for_selector('button[data-kind="media"]', timeout=POLL_TIMEOUT_MS)
                except Exception as exc:
                    rec.bootstrap_error = f"{type(exc).__name__}: {exc}"
                return rec

            def close_rec(rec: PageRec) -> None:
                try:
                    rec.ctx.close()
                except Exception:
                    pass

            def play_attempts(rec: PageRec):
                try:
                    return rec.page.evaluate("window.__djPlayAttempts ?? null")
                except Exception:
                    return None

            def status_text(rec: PageRec):
                try:
                    return rec.page.evaluate(JS_STATUS)
                except Exception:
                    return None

            def media_rows(rec: PageRec):
                try:
                    return rec.page.evaluate(JS_MEDIA_ROWS) or []
                except Exception:
                    return []

            def click_media(rec: PageRec, pick):
                rows = media_rows(rec)
                idx = pick(rows)
                if idx is None:
                    return {"clicked": False, "reason": "no matching media row", "rows": rows}
                rec.page.locator('button[data-kind="media"]').nth(idx).click(timeout=5000)
                return {"clicked": True, "index": idx, "row": rows[idx] if idx < len(rows) else None}

            def pick_first(_rows):
                return 0

            def pick_distinct_media(state):
                # Prefer distinct mp4 rows: text ending .mp4, or mock ids vid-*/hst-* (the hostile-name
                # fixture row is video/mp4 by mimeType even though its text has no extension).
                def pick(rows):
                    seen = state.setdefault("seen_idx", [])
                    for i, row in enumerate(rows):
                        if i in seen:
                            continue
                        text = (row.get("text") or "").lower()
                        fid = row.get("data_id") or ""
                        if text.endswith(".mp4") or fid.startswith("vid-") or fid.startswith("hst-"):
                            seen.append(i)
                            return i
                    for i in range(len(rows)):
                        if i not in seen:
                            seen.append(i)
                            return i
                    return None
                return pick

            # ---------- decode self-check (before app legs) ----------
            self_check = {"canPlayType_video_mp4": None, "loadedmetadata_fired": False,
                          "loadedmetadata_within_ms": 5000, "readyState": None,
                          "duration": None, "error_code": None, "fixture_decode_ok": False}
            try:
                rec = new_page("decode-self-check", DESKTOP)
                before_intercepts = len(intercepted)
                result2 = rec.page.evaluate(
                    """async ({src}) => {
                      const v = document.createElement('video');
                      v.preload = 'auto';
                      document.body.appendChild(v);
                      const canPlay = typeof v.canPlayType === 'function' ? v.canPlayType('video/mp4') : null;
                      const fired = await new Promise((resolve) => {
                        const timer = setTimeout(() => resolve(false), 5000);
                        v.addEventListener('loadedmetadata', () => { clearTimeout(timer); resolve(true); }, {once: true});
                        v.addEventListener('error', () => { clearTimeout(timer); resolve(false); }, {once: true});
                        v.src = src;
                        v.load();
                      });
                      const out = {canPlayType_video_mp4: canPlay, loadedmetadata_fired: fired,
                        readyState: v.readyState,
                        duration: Number.isFinite(v.duration) ? v.duration : null,
                        error_code: v.error ? v.error.code : null};
                      v.remove();
                      return out;
                    }""", {"src": f"{base}/api/files/fixture-self-check"})
                if result2 is not None:
                    self_check.update(result2)
                self_check["fixture_decode_ok"] = bool(self_check.get("loadedmetadata_fired"))
                self_check["intercepted_count_this_check"] = len(intercepted) - before_intercepts
                self_check["pageerrors"] = list(rec.pageerrors)
                close_rec(rec)
            except Exception as exc:
                self_check["error"] = f"{type(exc).__name__}: {exc}"
                report["errors"].append({"stage": "decode-self-check", "error": self_check["error"]})
            report["decode_self_check"] = self_check

            # ---------- leg 1: single select ----------
            leg1 = {"green_criteria": ".plyr wrapper count>=1 AND .plyr__controls count>0 AND __djPlayAttempts delta>=1 AND pageerrors empty",
                    "observations": {}, "green_pass": False, "failures": []}
            try:
                rec = new_page("leg1", DESKTOP)
                before_plays = play_attempts(rec) or 0
                box_before = rec.page.evaluate(JS_PLAYER_BOX)
                click = click_media(rec, pick_first)
                poll_until(lambda: rec.page.evaluate(JS_VIDEO).get("present"), timeout_ms=POLL_TIMEOUT_MS)
                _, ready_ok = poll_until(lambda: (rec.page.evaluate(JS_VIDEO).get("readyState") or 0) >= 1,
                                       timeout_ms=POLL_TIMEOUT_MS)
                video = rec.page.evaluate(JS_VIDEO)
                plyr_count = rec.page.locator(".plyr").count()
                controls_count = rec.page.locator(".plyr__controls").count()
                leg1["observations"] = {
                    "click": click, "player_box_before": box_before, "video": video,
                    "plyr_count": plyr_count, "plyr_controls_count": controls_count,
                    "play_attempts_before": before_plays,
                    "play_attempts_after": play_attempts(rec),
                    "play_attempts_delta": (play_attempts(rec) or 0) - before_plays,
                    "ready_state_reached_1_within_5000ms": ready_ok,
                    "pageerrors": list(rec.pageerrors), "status_text": status_text(rec),
                    "media_rows": media_rows(rec)}
                leg1["green_pass"] = bool(plyr_count >= 1 and controls_count > 0
                                          and leg1["observations"]["play_attempts_delta"] >= 1
                                          and not rec.pageerrors and video.get("present"))
                close_rec(rec)
            except Exception as exc:
                leg1["observations"]["error"] = f"{type(exc).__name__}: {exc}"
                report["errors"].append({"stage": "leg1", "error": leg1["observations"]["error"]})
            report["legs"]["leg1_single_select"] = leg1

            # ---------- leg 2: three sequential clicks ----------
            leg2 = {"green_criteria": "after 3 sequential media clicks: <video> count in .player == 1 AND .plyr wrapper count <=1 AND playlist rows == 3",
                    "observations": {}, "green_pass": False}
            try:
                rec = new_page("leg2", DESKTOP)
                clicks = []
                distinct_state: dict = {"seen_idx": [0]}
                pick = pick_distinct_media(distinct_state)
                for n in range(3):
                    # first click row 0 (stable signature); subsequent clicks prefer distinct mp4 rows
                    info = click_media(rec, pick_first if n == 0 else pick)
                    clicks.append(info)
                    want_rows = n + 1
                    poll_until(lambda want=want_rows: len(rec.page.evaluate(JS_PANEL).get("rows") or []) >= want,
                               timeout_ms=POLL_TIMEOUT_MS)
                panel = rec.page.evaluate(JS_PANEL)
                video_count = rec.page.locator(".player video").count()
                plyr_wrappers = rec.page.locator(".player .plyr").count()
                leg2["observations"] = {
                    "clicks": clicks, "video_count_in_player_box": video_count,
                    "total_video_count": rec.page.locator("video").count(),
                    "plyr_wrapper_count_in_player_box": plyr_wrappers,
                    "orphan_plyr_wrappers": max(0, plyr_wrappers - 1),
                    "playlist_panel": panel, "pageerrors": list(rec.pageerrors),
                    "status_text": status_text(rec)}
                leg2["green_pass"] = bool(video_count == 1 and plyr_wrappers <= 1
                                          and len(panel.get("rows") or []) == 3)
                close_rec(rec)
            except Exception as exc:
                leg2["observations"]["error"] = f"{type(exc).__name__}: {exc}"
                report["errors"].append({"stage": "leg2", "error": leg2["observations"]["error"]})
            report["legs"]["leg2_three_clicks_single_video"] = leg2

            # ---------- leg 3: playlist jump ----------
            leg3 = {"green_criteria": "precondition: rows>=1 and rows>=2 polls succeed, before-state has >=2 rows with aria-current on 'Track 2 of'; then clicking playlist 'Track 1' row moves aria-current to 'Track 1 of' (after != before, aria-change poll succeeds)",
                    "observations": {}, "green_pass": False}
            try:
                rec = new_page("leg3", DESKTOP)
                st: dict = {}
                pick = pick_distinct_media(st)
                c1 = click_media(rec, pick_first)
                distinct_state3 = st
                distinct_state3.setdefault("seen_idx", [0])
                _, rows_ge_1_ok = poll_until(lambda: len(rec.page.evaluate(JS_PANEL).get("rows") or []) >= 1)
                c2 = click_media(rec, pick)
                _, rows_ge_2_ok = poll_until(lambda: len(rec.page.evaluate(JS_PANEL).get("rows") or []) >= 2)
                before = rec.page.evaluate(JS_PANEL)
                clicked_row = None
                try:
                    loc = rec.page.locator('[aria-live="polite"] button').filter(has_text="Track 1 of").first
                    if loc.count() > 0:
                        clicked_row = loc.inner_text(timeout=3000)
                        loc.click(timeout=5000)
                except Exception as exc:
                    clicked_row = f"<click error {type(exc).__name__}: {exc}>"
                _, aria_changed_ok = poll_until(lambda: (rec.page.evaluate(JS_PANEL).get("aria_current_text") or "") != (before.get("aria_current_text") or ""),
                                                timeout_ms=POLL_TIMEOUT_MS)
                after = rec.page.evaluate(JS_PANEL)
                leg3["observations"] = {"clicks": [c1, c2], "clicked_playlist_row": clicked_row,
                                        "precondition_polls": {"rows_ge_1_ok": bool(rows_ge_1_ok),
                                                                "rows_ge_2_ok": bool(rows_ge_2_ok),
                                                                "aria_changed_ok": bool(aria_changed_ok)},
                                        "before_row_count": len(before.get("rows") or []),
                                        "before_aria_current_text": before.get("aria_current_text"),
                                        "after_aria_current_text": after.get("aria_current_text"),
                                        "aria_changed": (after.get("aria_current_text") or "") != (before.get("aria_current_text") or ""),
                                        "before": before, "after": after,
                                        "pageerrors": list(rec.pageerrors), "status_text": status_text(rec)}
                leg3["green_pass"] = bool(rows_ge_1_ok and rows_ge_2_ok and aria_changed_ok
                                          and len(before.get("rows") or []) >= 2
                                          and (before.get("aria_current_text") or "").startswith("Track 2 of")
                                          and clicked_row and not clicked_row.startswith("<")
                                          and (after.get("aria_current_text") or "").startswith("Track 1 of")
                                          and (after.get("aria_current_text") or "") != (before.get("aria_current_text") or ""))
                close_rec(rec)
            except Exception as exc:
                leg3["observations"]["error"] = f"{type(exc).__name__}: {exc}"
                report["errors"].append({"stage": "leg3", "error": leg3["observations"]["error"]})
            report["legs"]["leg3_playlist_jump"] = leg3

            # ---------- leg 4: search request count ----------
            leg4 = {"green_criteria": "typing 'song' char-by-char (50ms gaps) yields exactly ONE new /api/files listing request carrying q='song'",
                    "observations": {}, "green_pass": False}
            try:
                rec = new_page("leg4", DESKTOP)

                def listing_q_requests():
                    out = []
                    for u in rec.requests:
                        try:
                            parts = urllib.parse.urlsplit(u)
                        except Exception:
                            continue
                        if parts.path == "/api/files":
                            qs = urllib.parse.parse_qs(parts.query)
                            if "q" in qs:
                                out.append(request_shape(u))
                    return out

                baseline = listing_q_requests()
                search_loc = rec.page.locator('input[type="search"]').first
                search_loc.click(timeout=5000)
                search_loc.press_sequentially("song", delay=50, timeout=10000)
                # stability-settle poll (<=5000ms): stop after 700ms with no new q-request
                deadline = time.monotonic() + POLL_TIMEOUT_MS / 1000.0
                last_count = len(listing_q_requests())
                last_change = time.monotonic()
                while time.monotonic() < deadline:
                    # wait_for_timeout (not time.sleep): a Playwright API call pumps sync-API
                    # event delivery; pure sleep starves page.on('request') callbacks so the
                    # debounced (+200ms) fetch lands after press_sequentially returned unseen.
                    rec.page.wait_for_timeout(int(POLL_INTERVAL_S * 1000))
                    cur = len(listing_q_requests())
                    if cur != last_count:
                        last_count = cur
                        last_change = time.monotonic()
                    elif cur > len(baseline) and time.monotonic() - last_change >= 0.7:
                        break
                new_reqs = listing_q_requests()[len(baseline):]
                leg4["observations"] = {"phrase": "song", "baseline_q_request_count": len(baseline),
                                        "new_q_requests": new_reqs, "new_q_request_count": len(new_reqs),
                                        "all_listing_shapes_sample": [request_shape(u) for u in rec.requests if "/api/files" in u][:10],
                                        "pageerrors": list(rec.pageerrors), "status_text": status_text(rec)}
                leg4["green_pass"] = bool(len(new_reqs) == 1 and new_reqs[0].get("q") == "song")
                close_rec(rec)
            except Exception as exc:
                leg4["observations"]["error"] = f"{type(exc).__name__}: {exc}"
                report["errors"].append({"stage": "leg4", "error": leg4["observations"]["error"]})
            report["legs"]["leg4_search_requests"] = leg4

            # ---------- leg 5: player bar prev/next ----------
            leg5 = {"green_criteria": ".player-bar with Previous/Next buttons present; clicking Previous moves aria-current to Track 1 and Next returns it to Track 2; .now-playing text present",
                    "observations": {}, "green_pass": False}
            try:
                rec = new_page("leg5", DESKTOP)
                st5: dict = {}
                pick5 = pick_distinct_media(st5)
                click_media(rec, pick_first)
                st5.setdefault("seen_idx", [0])
                poll_until(lambda: len(rec.page.evaluate(JS_PANEL).get("rows") or []) >= 1)
                click_media(rec, pick5)
                poll_until(lambda: len(rec.page.evaluate(JS_PANEL).get("rows") or []) >= 2)
                before_panel = rec.page.evaluate(JS_PANEL)
                before_bar = rec.page.evaluate(JS_BAR)
                sequence = []
                cur_aria = before_panel.get("aria_current_text")
                for label in ("Previous track", "Next track"):
                    step = {"button": label, "clicked": False}
                    try:
                        bar_now = rec.page.evaluate(JS_BAR)
                        present = bar_now["prev_present"] if label.startswith("Prev") else bar_now["next_present"]
                        step["present_before_click"] = bool(present)
                        if present:
                            # click the exact bar button via JS-dispatched locator by aria-label
                            rec.page.locator(f'button[aria-label="{label}"]').first.click(timeout=5000)
                            step["clicked"] = True
                            poll_until(lambda cur=cur_aria: (rec.page.evaluate(JS_PANEL).get("aria_current_text") or "") != (cur or ""),
                                       timeout_ms=POLL_TIMEOUT_MS)
                            cur_aria = rec.page.evaluate(JS_PANEL).get("aria_current_text")
                    except Exception as exc:
                        step["error"] = f"{type(exc).__name__}: {exc}"
                    step["aria_current_after"] = cur_aria
                    step["now_playing_after"] = rec.page.evaluate(JS_BAR).get("now_playing_text")
                    sequence.append(step)
                after_panel = rec.page.evaluate(JS_PANEL)
                after_bar = rec.page.evaluate(JS_BAR)
                leg5["observations"] = {"before_panel": before_panel, "before_bar": before_bar,
                                        "click_sequence": sequence, "after_panel": after_panel,
                                        "after_bar": after_bar, "pageerrors": list(rec.pageerrors),
                                        "status_text": status_text(rec)}
                leg5["green_pass"] = bool(before_bar.get("bar_present") and before_bar.get("prev_present")
                                          and before_bar.get("next_present") and before_bar.get("now_playing_present")
                                          and sequence and sequence[0].get("clicked") and sequence[1].get("clicked")
                                          and (sequence[0].get("aria_current_after") or "").startswith("Track 1 of")
                                          and (sequence[1].get("aria_current_after") or "").startswith("Track 2 of"))
                close_rec(rec)
            except Exception as exc:
                leg5["observations"]["error"] = f"{type(exc).__name__}: {exc}"
                report["errors"].append({"stage": "leg5", "error": leg5["observations"]["error"]})
            report["legs"]["leg5_player_bar"] = leg5

            # ---------- leg 6: empty-player height ----------
            leg6 = {"green_criteria": ".player height before any selection < 1px (collapsed empty box) AND > 0px after first selection",
                    "observations": {}, "green_pass": False}
            try:
                rec = new_page("leg6", DESKTOP)
                before_box = rec.page.evaluate(JS_PLAYER_BOX)
                click = click_media(rec, pick_first)
                poll_until(lambda: rec.page.evaluate(JS_VIDEO).get("present"))
                after_box = rec.page.evaluate(JS_PLAYER_BOX)
                leg6["observations"] = {"before_selection": before_box, "click": click,
                                        "after_selection": after_box,
                                        "height_before": before_box.get("height"),
                                        "height_after": after_box.get("height"),
                                        "pageerrors": list(rec.pageerrors), "status_text": status_text(rec)}
                height_before = before_box.get("height")
                height_after = after_box.get("height")
                # L6-ZERO: never fall back on truthiness to a large sentinel
                # -- 0 is the legitimate collapsed height (height:0 /
                # display:none give rect.height 0, present=true) and a
                # truthiness fallback would make green unreachable.
                # None is a missing measurement (JS_PLAYER_BOX returns
                # height:null when .player is absent) and must fail, so
                # test `is not None` explicitly for both heights.
                leg6["green_pass"] = bool(
                    height_before is not None and height_before < 1
                    and height_after is not None and height_after > 0)
                close_rec(rec)
            except Exception as exc:
                leg6["observations"]["error"] = f"{type(exc).__name__}: {exc}"
                report["errors"].append({"stage": "leg6", "error": leg6["observations"]["error"]})
            report["legs"]["leg6_empty_player_height"] = leg6

            # ---------- leg 7: browse + player-bar button heights ----------
            leg7 = {"green_criteria": "minimum browse button height >= 24px AND every visible .player-bar (prev/next) button height >= 44px at both 1280x800 and 375x667 (WCAG 2.2 AA target-size floor; bar buttons are 44px-class targets)",
                    "viewports": {}, "green_pass": False}
            try:
                all_ok = True
                for label, viewport in (("desktop_1280x800", DESKTOP), ("mobile_375x667", MOBILE)):
                    rec = new_page(f"leg7-{label}", viewport)
                    poll_until(lambda r=rec: len(r.page.evaluate(JS_BROWSE_BUTTONS) or []) >= 1)
                    buttons = rec.page.evaluate(JS_BROWSE_BUTTONS) or []
                    heights = [b["height"] for b in buttons if isinstance(b.get("height"), (int, float))]
                    poll_until(lambda r=rec: len([b for b in (r.page.evaluate(JS_BAR_BUTTONS) or []) if b.get("visible")]) >= 1)
                    bar_buttons = rec.page.evaluate(JS_BAR_BUTTONS) or []
                    visible_bar = [b for b in bar_buttons if b.get("visible")]
                    bar_heights = [b["height"] for b in visible_bar if isinstance(b.get("height"), (int, float))]
                    entry = {"viewport": viewport, "button_count": len(buttons),
                             "heights_min": min(heights) if heights else None,
                             "heights_max": max(heights) if heights else None,
                             "count_under_24": sum(1 for h in heights if h < 24),
                             "count_under_44": sum(1 for h in heights if h < 44),
                             "sample": buttons[:8], "pageerrors": list(rec.pageerrors),
                             "bar_button_count": len(bar_buttons),
                             "bar_visible_count": len(visible_bar),
                             "bar_heights_min": min(bar_heights) if bar_heights else None,
                             "bar_heights_max": max(bar_heights) if bar_heights else None,
                             "bar_count_under_44": sum(1 for h in bar_heights if h < 44),
                             "bar_sample": visible_bar[:8]}
                    entry["green_pass"] = bool(heights and min(heights) >= 24 and bar_heights and min(bar_heights) >= 44)
                    all_ok = all_ok and entry["green_pass"]
                    leg7["viewports"][label] = entry
                    close_rec(rec)
                leg7["green_pass"] = bool(all_ok and leg7["viewports"])
            except Exception as exc:
                leg7["error"] = f"{type(exc).__name__}: {exc}"
                report["errors"].append({"stage": "leg7", "error": leg7["error"]})
            report["legs"]["leg7_button_heights"] = leg7

            # ---------- leg 8: mp3 row ----------
            leg8 = {"green_criteria": "clicking the .mp3 row does NOT produce the CODEC_UNSUPPORTED status text, and a play attempt is recorded",
                    "observations": {}, "green_pass": False}
            try:
                rec = new_page("leg8", DESKTOP)
                rows = media_rows(rec)
                mp3_idx = next((i for i, r in enumerate(rows) if (r.get("text") or "").lower().endswith(".mp3")), None)
                before_plays = play_attempts(rec) or 0
                clicked = None
                if mp3_idx is not None:
                    clicked = rows[mp3_idx]
                    rec.page.locator('button[data-kind="media"]').nth(mp3_idx).click(timeout=5000)
                    poll_until(lambda: ((rec.page.evaluate(JS_VIDEO).get("readyState") or 0) >= 1
                                        or bool(status_text(rec))))
                after_plays = play_attempts(rec)
                leg8["observations"] = {
                    "mp3_row_present": mp3_idx is not None, "mp3_row": clicked,
                    "status_text": status_text(rec),
                    "status_is_unsupported_literal": status_text(rec) == UNSUPPORTED_MP3_TEXT,
                    "video": rec.page.evaluate(JS_VIDEO),
                    "plyr_count": rec.page.locator(".plyr").count(),
                    "play_attempts_delta": (after_plays or 0) - before_plays,
                    "pageerrors": list(rec.pageerrors), "media_rows": rows}
                leg8["green_pass"] = bool(mp3_idx is not None
                                          and status_text(rec) != UNSUPPORTED_MP3_TEXT
                                          and leg8["observations"]["play_attempts_delta"] >= 1
                                          and leg8["observations"]["plyr_count"] >= 1)
                close_rec(rec)
            except Exception as exc:
                leg8["observations"]["error"] = f"{type(exc).__name__}: {exc}"
                report["errors"].append({"stage": "leg8", "error": leg8["observations"]["error"]})
            report["legs"]["leg8_mp3"] = leg8

            # ---------- leg 9: keyboard focus retention (A11Y-18 RED) ----------
            leg9 = {"green_criteria": "keyboard playlist jump: after focusing Track 1 row and pressing Enter, document.activeElement is the new aria-current row button (not BODY); keyboard Next to last track (nextBtn self-disable): document.activeElement is not BODY (expect .now-playing)",
                    "observations": {}, "green_pass": False}
            try:
                rec = new_page("leg9", DESKTOP)
                st9: dict = {}
                pick9 = pick_distinct_media(st9)
                c1_9 = click_media(rec, pick_first)
                st9.setdefault("seen_idx", [0])
                _, rows1_ok9 = poll_until(lambda: len(rec.page.evaluate(JS_PANEL).get("rows") or []) >= 1)
                c2_9 = click_media(rec, pick9)
                _, rows2_ok9 = poll_until(lambda: len(rec.page.evaluate(JS_PANEL).get("rows") or []) >= 2)
                before_panel9 = rec.page.evaluate(JS_PANEL)
                # 9a: focus Track 1 playlist row, activate with Enter (keyboard)
                row_loc = rec.page.locator('[aria-live="polite"] button').filter(has_text="Track 1 of").first
                row_present9 = row_loc.count() > 0
                focus_before9 = None
                if row_present9:
                    row_loc.focus(timeout=5000)
                    focus_before9 = rec.page.evaluate(JS_ACTIVE_ELEMENT)
                    rec.page.keyboard.press("Enter")
                _, aria1_ok9 = poll_until(lambda: (rec.page.evaluate(JS_PANEL).get("aria_current_text") or "").startswith("Track 1 of"), timeout_ms=POLL_TIMEOUT_MS)
                after_enter_panel9 = rec.page.evaluate(JS_PANEL)
                active_after_enter9 = rec.page.evaluate(JS_ACTIVE_ELEMENT)
                playlist_ok9 = bool(row_present9 and focus_before9 and not focus_before9.get("is_body")
                                    and aria1_ok9
                                    and active_after_enter9 and not active_after_enter9.get("is_body")
                                    and active_after_enter9.get("aria_current") == "true"
                                    and active_after_enter9.get("text") == (after_enter_panel9.get("aria_current_text") or "").strip())
                # 9b: focus Next, activate with Enter to reach last track (nextBtn self-disable)
                def next_disabled_now():
                    return rec.page.evaluate("() => { const b = document.querySelector('button[aria-label=\"Next track\"]'); return b ? !!b.disabled : null; }")
                next_loc = rec.page.locator('button[aria-label="Next track"]').first
                next_present9 = next_loc.count() > 0
                next_disabled_before9 = next_disabled_now()
                focus_next_before9 = None
                if next_present9:
                    next_loc.focus(timeout=5000)
                    focus_next_before9 = rec.page.evaluate(JS_ACTIVE_ELEMENT)
                    rec.page.keyboard.press("Enter")
                _, aria_last_ok9 = poll_until(lambda: (rec.page.evaluate(JS_PANEL).get("aria_current_text") or "").startswith("Track 2 of"), timeout_ms=POLL_TIMEOUT_MS)
                after_next_panel9 = rec.page.evaluate(JS_PANEL)
                active_after_next9 = rec.page.evaluate(JS_ACTIVE_ELEMENT)
                next_disabled_after9 = next_disabled_now()
                bar_ok9 = bool(next_present9 and focus_next_before9 and not focus_next_before9.get("is_body")
                               and next_disabled_after9 is True
                               and aria_last_ok9
                               and active_after_next9 and not active_after_next9.get("is_body")
                               and active_after_next9.get("is_now_playing"))
                leg9["observations"] = {
                    "method": "locator.focus() + page.keyboard.press('Enter') (keyboard activation; no mouse click on playlist row or bar button)",
                    "clicks_seed": [c1_9, c2_9],
                    "preconditions": {"rows_ge_1_ok": bool(rows1_ok9), "rows_ge_2_ok": bool(rows2_ok9),
                                      "before_panel": before_panel9},
                    "playlist_enter_jump": {"row_present": bool(row_present9),
                                            "active_before_enter": focus_before9,
                                            "aria_changed_to_track1_ok": bool(aria1_ok9),
                                            "panel_after_enter": after_enter_panel9,
                                            "active_after_enter": active_after_enter9,
                                            "focus_restored_to_current_row": bool(playlist_ok9)},
                    "bar_next_self_disable": {"next_present": bool(next_present9),
                                              "next_disabled_before": next_disabled_before9,
                                              "active_before_enter": focus_next_before9,
                                              "aria_changed_to_last_ok": bool(aria_last_ok9),
                                              "panel_after_next": after_next_panel9,
                                              "next_disabled_after": next_disabled_after9,
                                              "active_after_enter": active_after_next9,
                                              "focus_moved_to_now_playing": bool(bar_ok9)},
                    "pageerrors": list(rec.pageerrors), "status_text": status_text(rec)}
                leg9["green_pass"] = bool(playlist_ok9 and bar_ok9)
                close_rec(rec)
            except Exception as exc:
                leg9["observations"]["error"] = f"{type(exc).__name__}: {exc}"
                report["errors"].append({"stage": "leg9", "error": leg9["observations"]["error"]})
            report["legs"]["leg9_keyboard_focus"] = leg9

            try:
                browser.close()
            except Exception:
                pass
            browser = None

        # --- intercepted / escape accounting ---
        media_req_counts: dict[str, int] = {}
        for rec in all_recs:
            for u in rec.requests:
                try:
                    path = urllib.parse.urlsplit(u).path
                except Exception:
                    continue
                m = MEDIA_PATH_RE.match(path)
                if m:
                    fid = urllib.parse.unquote(m.group(1))
                    media_req_counts[fid] = media_req_counts.get(fid, 0) + 1
        intercepted_counts: dict[str, int] = {}
        for item in intercepted:
            intercepted_counts[item["id"]] = intercepted_counts.get(item["id"], 0) + 1
        escapes = [{"id": fid, "browser_requests": n, "intercepted": intercepted_counts.get(fid, 0)}
                   for fid, n in sorted(media_req_counts.items())
                   if n > intercepted_counts.get(fid, 0)]
        report["intercepted_media"] = {
            "count": len(intercepted), "ids": sorted(intercepted_counts.keys()),
            "per_id_intercepted": intercepted_counts,
            "per_id_browser_requests": media_req_counts,
            "escapes": escapes, "escape_count": len(escapes),
            "note": "an escape means the browser media request reached the server/mock instead of the route intercept; green run fails on any escape",
        }
        leg1_rows = report.get("legs", {}).get("leg1_single_select", {}).get("observations", {}).get("media_rows") or []
        report["mock"]["root_items_observed"] = [{"text": r.get("text"), "data_id": r.get("data_id")} for r in leg1_rows]

        # --- overall green ---
        leg_results = {name: bool(body.get("green_pass")) for name, body in report["legs"].items()}
        failed_legs = [name for name, ok in leg_results.items() if not ok]
        report["green_assertions"] = {
            "legs_total": len(leg_results), "legs_passed": sum(1 for ok in leg_results.values() if ok),
            "legs_failed": failed_legs,
            "fixture_decode_ok": bool(report.get("decode_self_check", {}).get("fixture_decode_ok")),
            "intercept_escapes": len(escapes),
            "cookie_mint_ok": bool(report.get("cookie_mint", {}).get("session_cookie_present")),
        }
        overall_green = bool(leg_results and all(leg_results.values())
                             and report["green_assertions"]["fixture_decode_ok"]
                             and len(escapes) == 0
                             and report["green_assertions"]["cookie_mint_ok"])
        report["overall_green"] = overall_green
        report["status"] = "ALL_PASS" if overall_green else "RED_OR_BLOCKING_FAILURES"
        exit_code = 0 if overall_green else 1

    except Exception as exc:
        report["errors"].append({"stage": "harness", "error": f"{type(exc).__name__}: {exc}"})
        report.setdefault("status", "HARNESS_FAILURE")
        exit_code = 1
    finally:
        teardown: dict = {}
        if browser is not None:
            try:
                browser.close()
                teardown["browser_closed"] = True
            except Exception:
                teardown["browser_closed"] = False
        else:
            teardown["browser_closed"] = True
        terminate_proc(server_proc, "server", teardown)
        terminate_proc(mock_proc, "mock", teardown)
        for label, path in (("server_log", server_log_path), ("mock_log", mock_log_path)):
            entry = {"bytes": 0, "tail_scrubbed": ""}
            try:
                if path is not None and Path(path).is_file():
                    data = Path(path).read_bytes()
                    entry["bytes"] = len(data)
                    tail = data[-2000:].decode("utf-8", errors="replace")
                    entry["tail_scrubbed"] = scrub(tail, secret_values)
            except Exception:
                pass
            teardown[label] = entry
        # session value must not linger in this process beyond teardown
        try:
            session = ""  # type: ignore[name-defined]
        except Exception:
            pass
        sandbox_removed = True
        if sandbox:
            shutil.rmtree(sandbox, ignore_errors=True)
            sandbox_removed = not Path(sandbox).exists()
        teardown["sandbox_removed"] = sandbox_removed
        teardown["all_child_processes_torn_down"] = bool(
            teardown.get("server", {}).get("torn_down", True)
            and teardown.get("mock", {}).get("torn_down", True)
            and teardown.get("browser_closed")
            and sandbox_removed)
        teardown["leftover_processes_checked"] = "server/mock exit codes recorded above; sandbox removed"
        report["teardown"] = teardown
        if "overall_green" not in report:
            report["overall_green"] = False
        # C2: persist per-page bootstrap errors (set in new_page) into JSON
        bootstrap_errors = []
        try:
            for _rec in all_recs:
                if getattr(_rec, "bootstrap_error", None):
                    bootstrap_errors.append({"page": _rec.label, "error": _rec.bootstrap_error})
        except Exception:
            pass
        report["bootstrap_errors"] = bootstrap_errors
        for _be in bootstrap_errors:
            _entry = {"stage": f"bootstrap:{_be['page']}", "error": _be["error"]}
            if _entry not in report.get("errors", []):
                report["errors"].append(_entry)
        # C2: final gate AFTER teardown, BEFORE write_report — exit 0 must not
        # contradict leak scan / teardown / sandbox / bootstrap evidence.
        _raw_gate = json.dumps(report, indent=2, ensure_ascii=False)
        _leak_scan_passed = not any(v and v in _raw_gate for v in secret_values)
        _final_gate = {
            "leak_scan_passed": _leak_scan_passed,
            "all_child_processes_torn_down": bool(teardown.get("all_child_processes_torn_down")),
            "sandbox_removed": bool(sandbox_removed),
            "browser_closed": bool(teardown.get("browser_closed")),
            "bootstrap_error_count": len(bootstrap_errors),
        }
        report["final_gate"] = _final_gate
        if isinstance(report.get("green_assertions"), dict):
            report["green_assertions"].update(_final_gate)
        if not (_leak_scan_passed and _final_gate["all_child_processes_torn_down"]
                and _final_gate["sandbox_removed"] and not bootstrap_errors):
            report["overall_green"] = False
            if report.get("status") == "ALL_PASS":
                report["status"] = "RED_OR_BLOCKING_FAILURES"
            exit_code = 1
        write_report(exit_code)

    # --- stdout summary (no secret values) ---
    print(f"bundle_sha256: {report.get('bundle', {}).get('sha256')}")
    print(f"fixture_decode_ok: {report.get('decode_self_check', {}).get('fixture_decode_ok')} "
          f"(canPlayType={report.get('decode_self_check', {}).get('canPlayType_video_mp4')!r} "
          f"loadedmetadata={report.get('decode_self_check', {}).get('loadedmetadata_fired')} "
          f"readyState={report.get('decode_self_check', {}).get('readyState')})")
    for name, body in report.get("legs", {}).items():
        print(f"{name}: green_pass={bool(body.get('green_pass'))}")
    print(f"overall_green: {report.get('overall_green')}")
    print(f"json: {out_path}")
    print(f"exit: {exit_code}")
    return exit_code


if __name__ == "__main__":
    raise SystemExit(main())

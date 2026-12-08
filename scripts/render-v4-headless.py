#!/usr/bin/env python3
"""
Portable ACID-309 v4 Headless Music Renderer (Offline & Online).
Used by `bin/acid309-v4-mcp.mjs` and direct CLI invocation on Windows, macOS, and Linux.

- Offline-first: if local `dist-pages/` exists (run `npm run build:pages` once) or `--static-dir` is passed,
  serves it on an ephemeral 127.0.0.1 HTTP server with COOP/COEP/CORP headers so rendering runs 100% offline.
- Online fallback (or `--online` / `--url https://acid309.pages.dev/`): renders against the hosted static site.
- Optional Windows browser-isolation preload: set `ACID309_CHROMIUM_ISOLATE_CJS` to preload a custom launcher hook.
"""

from __future__ import annotations

import argparse
import json
import mimetypes
import os
import re
import shutil
import sys
import tempfile
import threading
import time
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_STATIC_DIR = REPO_ROOT / "dist-pages"
DEFAULT_PROFILE = Path(os.environ.get("ACID309_CACHE_DIR") or (Path.home() / ".cache" / "acid309-v4" / "browser-profile"))
DEFAULT_URL = "https://acid309.pages.dev/"
VALID_FORMATS = ("mp3", "wav", "midi", "od")


def apply_optional_isolation_preload() -> None:
    """Optionally preload a Chromium isolation script if configured via ACID309_CHROMIUM_ISOLATE_CJS."""
    preload = os.environ.get("ACID309_CHROMIUM_ISOLATE_CJS", "").strip()
    if not preload:
        return
    preload_path = Path(preload)
    if not preload_path.exists():
        raise RuntimeError(f"Configured ACID309_CHROMIUM_ISOLATE_CJS not found: {preload_path}")
    flag = f"--require={preload_path.as_posix()}"
    cur = os.environ.get("NODE_OPTIONS", "")
    if preload_path.name not in cur:
        os.environ["NODE_OPTIONS"] = f"{cur} {flag}".strip()


def safe_slug(text: str) -> str:
    cleaned = re.sub(r'[\\/:*?"<>|\s]+', "-", (text or "").strip())
    cleaned = re.sub(r"-+", "-", cleaned).strip("-")
    return cleaned[:80] or "acid309-track"


def load_song_input(json_arg: str) -> tuple[str, str]:
    if json_arg == "-":
        raw = sys.stdin.read()
    else:
        raw = Path(json_arg).read_text(encoding="utf-8")
    title = "acid309-track"
    try:
        parsed = json.loads(raw)
        if isinstance(parsed, dict) and isinstance(parsed.get("title"), str) and parsed["title"].strip():
            title = parsed["title"].strip()
    except Exception:
        m = re.search(r'"title"\s*:\s*"([^"]+)"', raw)
        if m:
            title = m.group(1).strip()
    return raw, title


def find_chromium_executable() -> str | None:
    """Locate an installed Chromium/Chrome binary (explicit env, Playwright cache, or OS Chrome/Edge)."""
    explicit = os.environ.get("ACID309_CHROMIUM_EXE", "").strip()
    if explicit and Path(explicit).exists():
        return str(Path(explicit).resolve())

    roots: list[Path] = []
    if os.environ.get("PLAYWRIGHT_BROWSERS_PATH"):
        roots.append(Path(os.environ["PLAYWRIGHT_BROWSERS_PATH"]))
    if sys.platform == "win32":
        roots.append(Path.home() / "AppData/Local/ms-playwright")
    elif sys.platform == "darwin":
        roots.append(Path.home() / "Library/Caches/ms-playwright")
    else:
        roots.append(Path.home() / ".cache/ms-playwright")

    candidates: list[Path] = []
    patterns = (
        ("chromium-*/chrome-win64/chrome.exe", "chromium-*/chrome-win/chrome.exe")
        if sys.platform == "win32"
        else ("chromium-*/chrome-mac/Chromium.app/Contents/MacOS/Chromium",)
        if sys.platform == "darwin"
        else ("chromium-*/chrome-linux/chrome",)
    )
    for root in roots:
        if not root.exists():
            continue
        for pat in patterns:
            candidates.extend(sorted(root.glob(pat), reverse=True))

    if sys.platform == "win32":
        for sys_path in (
            Path("C:/Program Files/Google/Chrome/Application/chrome.exe"),
            Path("C:/Program Files (x86)/Google/Chrome/Application/chrome.exe"),
            Path("C:/Program Files/Microsoft/Edge/Application/msedge.exe"),
            Path("C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe"),
        ):
            if sys_path.exists():
                candidates.append(sys_path)
    elif sys.platform == "darwin":
        mac_chrome = Path("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome")
        if mac_chrome.exists():
            candidates.append(mac_chrome)
    else:
        for name in ("google-chrome", "chromium", "chromium-browser"):
            found = shutil.which(name)
            if found:
                candidates.append(Path(found))

    for c in candidates:
        if c.exists():
            return str(c.resolve())
    return None


def start_local_static_server(static_dir: Path) -> tuple[ThreadingHTTPServer, str]:
    mimetypes.add_type("application/wasm", ".wasm")
    mimetypes.add_type("application/javascript", ".js")
    mimetypes.add_type("application/javascript", ".mjs")
    mimetypes.add_type("application/octet-stream", ".part0")
    mimetypes.add_type("application/octet-stream", ".part1")
    mimetypes.add_type("application/octet-stream", ".sf2")

    root_str = str(static_dir.resolve())

    class IsolatedStaticHandler(SimpleHTTPRequestHandler):
        def __init__(self, *args, **kwargs):
            super().__init__(*args, directory=root_str, **kwargs)

        def end_headers(self):
            self.send_header("Cross-Origin-Opener-Policy", "same-origin")
            self.send_header("Cross-Origin-Embedder-Policy", "require-corp")
            self.send_header("Cross-Origin-Resource-Policy", "same-origin")
            self.send_header("X-Content-Type-Options", "nosniff")
            super().end_headers()

        def log_message(self, format, *args):
            pass

    server = ThreadingHTTPServer(("127.0.0.1", 0), IsolatedStaticHandler)
    port = server.server_address[1]
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    return server, f"http://127.0.0.1:{port}/"


def open_context(playwright, profile_dir: Path):
    profile_dir.mkdir(parents=True, exist_ok=True)
    exe = find_chromium_executable()
    launch_kwargs: dict[str, object] = {
        "headless": True,
        "accept_downloads": True,
        "viewport": {"width": 1280, "height": 840},
    }
    if exe:
        launch_kwargs["executable_path"] = exe
    temp_profile: Path | None = None
    try:
        ctx = playwright.chromium.launch_persistent_context(
            user_data_dir=str(profile_dir.resolve()),
            **launch_kwargs,
        )
        return ctx, temp_profile
    except Exception:
        temp_profile = Path(tempfile.mkdtemp(prefix="acid309-prof-"))
        ctx = playwright.chromium.launch_persistent_context(
            user_data_dir=str(temp_profile.resolve()),
            **launch_kwargs,
        )
        return ctx, temp_profile


def wait_for_ready(page, timeout_ms: int) -> None:
    page.wait_for_function(
        """() => {
          const btn = document.getElementById('btnExportWav');
          const status = document.getElementById('renderStatus')?.textContent || '';
          return Boolean(btn && !btn.disabled && status.includes('준비 완료'));
        }""",
        timeout=timeout_ms,
    )


def main() -> int:
    parser = argparse.ArgumentParser(description="Render acid309.v4 JSON to MP3/WAV/MIDI/.od offline or via pages.dev")
    parser.add_argument("--json", required=True, help="Path to acid309.v4 JSON file (or '-' for stdin)")
    parser.add_argument("--out-dir", default=".", help="Output directory for downloaded audio files")
    parser.add_argument("--name", default=None, help="Output filename stem (without extension)")
    parser.add_argument(
        "--format",
        default="mp3",
        help="Comma-separated formats to export: mp3,wav,midi,od (default: mp3)",
    )
    parser.add_argument("--url", default=None, help="Explicit ACID-309 v4 URL (overrides local offline mode)")
    parser.add_argument("--online", action="store_true", help=f"Force online rendering via {DEFAULT_URL}")
    parser.add_argument(
        "--static-dir",
        default=None,
        help="Local dist-pages directory for 100%% offline rendering (auto-detected: <repo>/dist-pages)",
    )
    parser.add_argument("--od-vol", type=int, default=None, help="openDAW stem volume 0..150 (optional)")
    parser.add_argument("--sf2-vol", type=int, default=None, help="SF2 stem volume 0..150 (optional)")
    parser.add_argument("--od-mute", action="store_true", help="Mute openDAW stem before export")
    parser.add_argument("--sf2-mute", action="store_true", help="Mute SF2 stem before export")
    parser.add_argument("--validate-only", action="store_true", help="Validate & render without downloading files")
    parser.add_argument("--timeout", type=int, default=120, help="Timeout in seconds (default: 120)")
    args = parser.parse_args()

    formats = [f.strip().lower() for f in args.format.split(",") if f.strip()]
    for fmt in formats:
        if fmt not in VALID_FORMATS:
            print(json.dumps({"ok": False, "error": f"Unsupported format '{fmt}'. Use: {', '.join(VALID_FORMATS)}"}, ensure_ascii=False))
            return 1

    raw_text, detected_title = load_song_input(args.json)
    stem = safe_slug(args.name or detected_title)
    out_dir = Path(args.out_dir).resolve()
    if not args.validate_only:
        out_dir.mkdir(parents=True, exist_ok=True)

    local_server: ThreadingHTTPServer | None = None
    render_mode = "online"
    if args.url:
        target_url = args.url
    elif args.online:
        target_url = DEFAULT_URL
    else:
        cand = Path(args.static_dir) if args.static_dir else DEFAULT_STATIC_DIR
        if (cand / "index.html").exists() and (cand / "v4/vendor/v4-engine.bundle.js").exists():
            local_server, target_url = start_local_static_server(cand)
            render_mode = "offline-local"
        else:
            target_url = DEFAULT_URL

    apply_optional_isolation_preload()
    from playwright.sync_api import sync_playwright

    timeout_ms = max(15, args.timeout) * 1000
    t0 = time.perf_counter()

    try:
        with sync_playwright() as p:
            ctx, temp_profile = open_context(p, DEFAULT_PROFILE)
            try:
                page = ctx.pages[0] if ctx.pages else ctx.new_page()
                console_errors: list[str] = []
                page_errors: list[str] = []
                page.on("console", lambda msg: console_errors.append(msg.text) if msg.type == "error" else None)
                page.on("pageerror", lambda err: page_errors.append(str(err)))

                page.goto(target_url, wait_until="domcontentloaded", timeout=timeout_ms)
                wait_for_ready(page, timeout_ms)

                page.click("#tabJsonInput")
                page.evaluate(
                    """() => {
                      const diag = document.getElementById('diagText');
                      if (diag) diag.textContent = '__PENDING_VALIDATION__';
                      const strip = document.getElementById('diagStrip');
                      if (strip) strip.classList.remove('is-ok', 'is-warn', 'is-err');
                    }"""
                )
                page.eval_on_selector(
                    "#jsonInput",
                    "(el, v) => { el.value = v; el.dispatchEvent(new Event('input', { bubbles: true })); }",
                    raw_text,
                )
                page.click("#btnRenderJson")

                page.wait_for_function(
                    """() => {
                      const t = document.getElementById('diagText')?.textContent || '';
                      return t !== '__PENDING_VALIDATION__' && t.length > 0;
                    }""",
                    timeout=30000,
                )

                diag_state = page.evaluate(
                    """() => {
                      const strip = document.getElementById('diagStrip');
                      const text = document.getElementById('diagText')?.textContent || '';
                      const items = Array.from(document.querySelectorAll('#diagList li')).map(li => li.textContent || '');
                      return {
                        isErr: Boolean(strip?.classList.contains('is-err')),
                        isWarn: Boolean(strip?.classList.contains('is-warn')),
                        text,
                        items,
                      };
                    }"""
                )

                if diag_state["isErr"]:
                    print(
                        json.dumps(
                            {
                                "ok": False,
                                "stage": "validation",
                                "diagnostics": diag_state["text"],
                                "issues": diag_state["items"],
                            },
                            ensure_ascii=False,
                            indent=2,
                        )
                    )
                    return 2

                page.wait_for_timeout(250)
                wait_for_ready(page, timeout_ms)

                if any(v is not None for v in (args.od_vol, args.sf2_vol)) or args.od_mute or args.sf2_mute:
                    page.evaluate(
                        """(opts) => {
                          if (typeof globalThis.__acid309SetStem === 'function') {
                            globalThis.__acid309SetStem(opts);
                          }
                        }""",
                        {
                            "odVol": args.od_vol,
                            "sf2Vol": args.sf2_vol,
                            "odMute": bool(args.od_mute),
                            "sf2Mute": bool(args.sf2_mute),
                        },
                    )

                meta = page.evaluate(
                    """() => {
                      const m = globalThis.__acid309Meta || {};
                      return {
                        title: m.title || document.getElementById('songTitle')?.textContent?.trim() || '',
                        specs: m.specs || document.getElementById('songSpecs')?.textContent?.trim() || '',
                        lufs: m.lufs || '',
                        peak: m.peak || '',
                        iso: m.iso || '',
                        status: m.status || document.getElementById('renderStatus')?.textContent?.trim() || '',
                        sf2: m.sf2 || '',
                        tracks: m.tracks || '',
                      };
                    }"""
                )

                exported: dict[str, dict[str, object]] = {}
                if not args.validate_only:
                    btn_map = {
                        "mp3": ("#btnExportMp3", ".mp3"),
                        "wav": ("#btnExportWav", ".wav"),
                        "midi": ("#btnExportMidi", ".mid"),
                        "od": ("#btnExportOd", ".od"),
                    }
                    for fmt in formats:
                        selector, ext = btn_map[fmt]
                        with page.expect_download(timeout=timeout_ms) as dl_info:
                            if page.locator(selector).count() > 0:
                                page.click(selector)
                            else:
                                page.evaluate("(f) => globalThis.__acid309Export?.(f)", fmt)
                        dl = dl_info.value
                        dest = out_dir / f"{stem}{ext}"
                        dl.save_as(str(dest))
                        exported[fmt] = {
                            "path": str(dest),
                            "bytes": dest.stat().st_size,
                            "suggested": dl.suggested_filename,
                        }

                result = {
                    "ok": True,
                    "mode": render_mode,
                    "url": target_url,
                    "elapsed_sec": round(time.perf_counter() - t0, 2),
                    "diagnostics": diag_state["text"],
                    "warnings": diag_state["items"] if diag_state["isWarn"] else [],
                    **meta,
                    "files": exported,
                    "console_errors": console_errors,
                    "page_errors": page_errors,
                }
                print(json.dumps(result, ensure_ascii=False, indent=2))
                return 0
            finally:
                ctx.close()
                if temp_profile and temp_profile.exists():
                    shutil.rmtree(temp_profile, ignore_errors=True)
    finally:
        if local_server is not None:
            local_server.shutdown()
            local_server.server_close()


if __name__ == "__main__":
    raise SystemExit(main())

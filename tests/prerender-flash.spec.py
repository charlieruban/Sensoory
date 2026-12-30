#!/usr/bin/env python3
"""
Sensoory Prerender Flash Elimination Verification & Cold-Load Capture Suite.

Verifies against real compiled dist/ output using a deterministic gated
ThreadingHTTPServer so mid-boot frames under Slow 4G are captured without
timing flakes:
1. Build, SEO, Analytics & Service Worker v8 Integrity
2. Real BEFORE (simulated pre-fix plain SEO flash) vs AFTER (calm Sensoory
   boot shell -> smooth fade to designed app) screenshots & animated GIFs
3. No-JS / Crawler Accessibility Verification (javascript_enabled=False)
4. Multi-Route Direct Load Matrix & 360/390/430/768/1440px Responsive Checks
"""

import functools
import http.server
import io
import json
import os
import re
import socketserver
import sys
import threading
import time
import zlib
from playwright.sync_api import sync_playwright

try:
    from PIL import Image
    HAS_PIL = True
except Exception:
    HAS_PIL = False

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DIST_DIR = os.path.join(REPO_ROOT, "dist")
OUT_DIR = os.environ.get(
    "PRERENDER_FLASH_OUT_DIR",
    os.path.join(REPO_ROOT, "docs", "previews", "prerender-flash"),
)
PORT = 8781
BASE = f"http://127.0.0.1:{PORT}"

FORBIDDEN_CDNS = (
    "cdn.tailwindcss.com",
    "fonts.googleapis.com",
    "fonts.gstatic.com",
    "gstatic.com/firebasejs",
    "unpkg.com",
)


def find_sample_experience_path():
    exp_dir = os.path.join(DIST_DIR, "experience")
    if os.path.isdir(exp_dir):
        for name in sorted(os.listdir(exp_dir)):
            if os.path.isfile(os.path.join(exp_dir, name, "index.html")):
                return f"/experience/{name}/"
    return "/experience/white-water-rafting-through-class-iv-rapids/"


def audit_dist():
    html_files = []
    for root, _, files in os.walk(DIST_DIR):
        for fn in files:
            if fn.endswith(".html"):
                html_files.append(os.path.join(root, fn))

    ga_wrong = 0
    gtm = 0
    noindex = 0
    cdn_leaks = 0
    missing_boot_shell = 0
    missing_critical_css = 0
    missing_modulepreload = 0

    for fp in html_files:
        s = open(fp, "r", encoding="utf-8").read()
        if len(re.findall(r"googletagmanager\.com/gtag/js\?id=G-53KVQR4SPR", s)) != 1:
            ga_wrong += 1
        if len(re.findall(r"G-53KVQR4SPR", s)) != 2:
            ga_wrong += 1
        if re.search(r"GTM-|googletagmanager\.com/gtm\.js", s, re.I):
            gtm += 1
        if re.search(r"noindex", s, re.I):
            noindex += 1
        if any(pat in s for pat in FORBIDDEN_CDNS):
            cdn_leaks += 1
        if 'id="sensoory-boot-shell"' not in s or 'id="sensoory-seo-prerender"' not in s:
            missing_boot_shell += 1
        if 'id="sensoory-critical-css"' not in s:
            missing_critical_css += 1
        if not re.search(r'<link rel="modulepreload" href="/app\.js\?v=[0-9a-f]{8}"', s):
            missing_modulepreload += 1

    home_html = open(os.path.join(DIST_DIR, "index.html"), "r", encoding="utf-8").read()
    m_css = re.search(r'<style id="sensoory-critical-css">([\s\S]*?)</style>', home_html)
    assert m_css, "Inline critical CSS missing from dist/index.html"
    crit_bytes = m_css.group(1).encode("utf-8")

    sw_txt = open(os.path.join(DIST_DIR, "sw.js"), "r", encoding="utf-8").read()
    sitemap = open(os.path.join(DIST_DIR, "sitemap.xml"), "r", encoding="utf-8").read()
    locs = re.findall(r"<loc>(.*?)</loc>", sitemap)
    non_trailing = sum(1 for u in locs if not u.endswith("/"))

    audit = {
        "htmlFiles": len(html_files),
        "homeHtmlBytes": len(home_html.encode("utf-8")),
        "criticalCssRawBytes": len(crit_bytes),
        "criticalCssGzipBytes": len(zlib.compress(crit_bytes, 9)),
        "swCacheV8": "sensoory-v8-" in sw_txt,
        "sitemapUrls": len(locs),
        "sitemapNonTrailing": non_trailing,
        "gaWrong": ga_wrong,
        "gtm": gtm,
        "noindex": noindex,
        "cdnLeaks": cdn_leaks,
        "missingBootShell": missing_boot_shell,
        "missingCriticalCss": missing_critical_css,
        "missingModulepreload": missing_modulepreload,
    }
    assert audit["swCacheV8"], audit
    assert audit["sitemapUrls"] == 51 and audit["sitemapNonTrailing"] == 0, audit
    assert audit["gaWrong"] == 0 and audit["gtm"] == 0 and audit["noindex"] == 0, audit
    assert audit["cdnLeaks"] == 0, audit
    assert audit["missingBootShell"] == 0 and audit["missingCriticalCss"] == 0 and audit["missingModulepreload"] == 0, audit
    return audit


def launch_browser(p):
    chrome_path = "/usr/bin/google-chrome"
    if os.path.exists(chrome_path):
        return p.chromium.launch(executable_path=chrome_path, headless=True)
    return p.chromium.launch(headless=True)


def save_gif(frames_png_bytes, out_path, durations_ms, max_width=760):
    if not HAS_PIL or not frames_png_bytes:
        return False
    pil_frames = []
    for raw in frames_png_bytes:
        im = Image.open(io.BytesIO(raw)).convert("RGB")
        if im.width > max_width:
            ratio = max_width / float(im.width)
            im = im.resize((max_width, int(im.height * ratio)), Image.Resampling.LANCZOS)
        pil_frames.append(im.convert("P", palette=Image.Palette.ADAPTIVE, colors=128))
    pil_frames[0].save(
        out_path,
        save_all=True,
        append_images=pil_frames[1:],
        duration=durations_ms,
        loop=0,
        optimize=True,
    )
    return True


def start_gated_server(gate_event):
    class GatedHandler(http.server.SimpleHTTPRequestHandler):
        def log_message(self, format, *args):
            return

        def do_GET(self):
            if self.path.startswith("/app.js"):
                gate_event.wait(timeout=8.0)
            super().do_GET()

    handler = functools.partial(GatedHandler, directory=DIST_DIR)

    class ReusableThreadingHTTPServer(socketserver.ThreadingMixIn, http.server.HTTPServer):
        allow_reuse_address = True
        daemon_threads = True

    srv = ReusableThreadingHTTPServer(("127.0.0.1", PORT), handler)
    th = threading.Thread(target=srv.serve_forever, daemon=True)
    th.start()
    return srv


def make_route_handler(forbidden_requests, simulate_before_flash=False):
    def handle(route):
        url = route.request.url
        if any(pat in url for pat in FORBIDDEN_CDNS):
            forbidden_requests.append(url)
            return route.abort("internetdisconnected")
        if not url.startswith(BASE):
            return route.abort("internetdisconnected")
        if simulate_before_flash and (url == f"{BASE}/" or url == f"{BASE}/index.html"):
            raw = open(os.path.join(DIST_DIR, "index.html"), "r", encoding="utf-8").read()
            old_html = re.sub(r'<style id="sensoory-critical-css">[\s\S]*?</style>', '', raw)
            old_html = old_html.replace("root.classList.add('sensoory-js-booting');", "")
            old_html = re.sub(r'<div id="sensoory-boot-shell"[\s\S]*?<!-- App Root -->', '<!-- App Root -->', old_html)
            return route.fulfill(status=200, content_type="text/html; charset=utf-8", body=old_html)
        return route.continue_()
    return handle


def wait_hydrated(page):
    page.wait_for_function(
        "() => document.documentElement.classList.contains('sensoory-app-ready') && !document.getElementById('sensoory-boot-shell') && window.Sensoory && document.querySelector('header') && document.querySelectorAll('i[data-lucide]').length === 0",
        timeout=20000,
    )
    page.wait_for_timeout(120)


def main():
    os.makedirs(OUT_DIR, exist_ok=True)
    audit = audit_dist()
    sample_exp_path = find_sample_experience_path()

    app_js_gate = threading.Event()
    app_js_gate.set()
    srv = start_gated_server(app_js_gate)
    time.sleep(0.3)

    errors = []
    forbidden_requests = []
    report = {
        "audit": audit,
        "coldLoad": {},
        "noJsCrawler": {},
        "directRoutes": {},
        "widths": {},
        "interactions": {},
        "captures": [],
        "errors": errors,
        "forbiddenRequests": forbidden_requests,
    }

    try:
        with sync_playwright() as p:
            browser = launch_browser(p)

            # 1. BEFORE capture (exact old flashing plain SEO text while app.js is in flight)
            for label, w, h in [("desktop-1440", 1440, 900), ("mobile-390", 390, 844)]:
                app_js_gate.clear()
                ctx = browser.new_context(viewport={"width": w, "height": h})
                ctx.route("**/*", make_route_handler(forbidden_requests, simulate_before_flash=True))
                page = ctx.new_page()
                page.goto(f"{BASE}/", wait_until="commit", timeout=20000)
                page.wait_for_selector("#sensoory-seo-prerender h1", state="attached", timeout=10000)
                page.wait_for_timeout(200)
                fn = f"before-cold-load-{label}.png"
                page.screenshot(path=os.path.join(OUT_DIR, fn))
                report["captures"].append(fn)
                app_js_gate.set()
                ctx.close()

            # 2. AFTER cold-load Slow-4G proof (app.js gated -> inspect calm boot shell -> release -> smooth fade to app)
            for label, w, h in [("desktop-1440", 1440, 900), ("mobile-390", 390, 844)]:
                app_js_gate.clear()
                ctx = browser.new_context(viewport={"width": w, "height": h})
                ctx.route("**/*", make_route_handler(forbidden_requests, simulate_before_flash=False))
                page = ctx.new_page()
                page.on("pageerror", lambda e, lb=label: errors.append(f"cold-{lb}: {e}"))
                page.goto(f"{BASE}/", wait_until="commit", timeout=20000)
                page.wait_for_selector("#sensoory-boot-shell", state="attached", timeout=10000)
                page.wait_for_timeout(180)

                mid_boot = page.evaluate("""() => {
                    const shell = document.getElementById('sensoory-boot-shell');
                    const pre = document.getElementById('sensoory-seo-prerender');
                    const shellCs = shell ? getComputedStyle(shell) : null;
                    const preCs = pre ? getComputedStyle(pre) : null;
                    return {
                        jsBootingClass: document.documentElement.classList.contains('sensoory-js-booting'),
                        shellVisible: !!shellCs && shellCs.display !== 'none' && parseFloat(shellCs.opacity) > 0.5,
                        shellBg: shellCs ? shellCs.backgroundColor : '',
                        prerenderHidden: !pre || (preCs && preCs.display === 'none') || pre.getBoundingClientRect().height === 0,
                        bodyBg: getComputedStyle(document.body).backgroundColor,
                    };
                }""")
                assert mid_boot["jsBootingClass"] is True, mid_boot
                assert mid_boot["shellVisible"] is True, mid_boot
                assert mid_boot["prerenderHidden"] is True, f"Plain SEO text flashed during boot! {mid_boot}"
                assert mid_boot["bodyBg"] == "rgb(250, 249, 245)", mid_boot

                boot_png = page.screenshot()
                boot_fn = f"after-cold-load-boot-{label}.png"
                with open(os.path.join(OUT_DIR, boot_fn), "wb") as bf:
                    bf.write(boot_png)
                report["captures"].append(boot_fn)

                # Release app.js and verify smooth hydration + clean removal of boot shell & prerender DOM
                app_js_gate.set()
                wait_hydrated(page)
                post_boot = page.evaluate("""() => ({
                    appReadyClass: document.documentElement.classList.contains('sensoory-app-ready'),
                    jsBootingStillSet: document.documentElement.classList.contains('sensoory-js-booting'),
                    shellStillInDom: !!document.getElementById('sensoory-boot-shell'),
                    prerenderStillInDom: !!document.getElementById('sensoory-seo-prerender'),
                    hasHeroMoodCard: !!document.querySelector('.hero-mood-card'),
                    overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
                })""")
                assert post_boot["appReadyClass"] is True and not post_boot["jsBootingStillSet"], post_boot
                assert not post_boot["shellStillInDom"] and not post_boot["prerenderStillInDom"], post_boot
                assert post_boot["hasHeroMoodCard"] is True and not post_boot["overflow"], post_boot

                ready_png = page.screenshot()
                ready_fn = f"after-cold-load-ready-{label}.png"
                with open(os.path.join(OUT_DIR, ready_fn), "wb") as rf:
                    rf.write(ready_png)
                report["captures"].append(ready_fn)

                gif_fn = f"after-cold-load-flow-{label}.gif"
                if save_gif([boot_png, ready_png], os.path.join(OUT_DIR, gif_fn), [750, 1400], max_width=min(w, 760)):
                    report["captures"].append(gif_fn)

                report["coldLoad"][label] = {"midBoot": mid_boot, "postBoot": post_boot}
                ctx.close()

            # 3. No-JS / Crawler Verification (javascript_enabled=False)
            app_js_gate.set()
            for rpath in ["/", "/experiences/", "/blog/", "/countries/japan/"]:
                ctx_nojs = browser.new_context(viewport={"width": 1280, "height": 840}, java_script_enabled=False)
                ctx_nojs.route("**/*", make_route_handler(forbidden_requests))
                p_nojs = ctx_nojs.new_page()
                p_nojs.goto(f"{BASE}{rpath}", wait_until="domcontentloaded", timeout=20000)
                nojs_info = p_nojs.evaluate("""() => {
                    const shell = document.getElementById('sensoory-boot-shell');
                    const pre = document.getElementById('sensoory-seo-prerender');
                    return {
                        shellHidden: !shell || getComputedStyle(shell).display === 'none',
                        prerenderVisible: !!pre && getComputedStyle(pre).display !== 'none' && pre.getBoundingClientRect().height > 100,
                        h1Text: pre && pre.querySelector('h1') ? pre.querySelector('h1').textContent.trim() : '',
                        linkCount: pre ? pre.querySelectorAll('a[href]').length : 0,
                    };
                }""")
                assert nojs_info["shellHidden"] is True, (rpath, nojs_info)
                assert nojs_info["prerenderVisible"] is True and len(nojs_info["h1Text"]) > 3, (rpath, nojs_info)
                report["noJsCrawler"][rpath] = nojs_info
                ctx_nojs.close()

            # 4. Direct Route Cold-Load Matrix (zero flash + clean hydration across all routes)
            direct_routes = [
                "/",
                "/experiences/",
                "/discover/",
                "/calendar/",
                "/lists/",
                "/contact/",
                "/blog/",
                "/countries/japan/",
                sample_exp_path,
            ]
            ctx_r = browser.new_context(viewport={"width": 1440, "height": 900})
            ctx_r.route("**/*", make_route_handler(forbidden_requests))
            pr = ctx_r.new_page()
            pr.on("pageerror", lambda e: errors.append(f"routes: {e}"))
            for rpath in direct_routes:
                app_js_gate.clear()
                pr.goto(f"{BASE}{rpath}", wait_until="commit", timeout=20000)
                pr.wait_for_selector("#sensoory-boot-shell", state="attached", timeout=10000)
                pr.wait_for_timeout(80)
                pre_hidden_mid = pr.evaluate("""() => {
                    const pre = document.getElementById('sensoory-seo-prerender');
                    const shell = document.getElementById('sensoory-boot-shell');
                    return (!pre || getComputedStyle(pre).display === 'none' || pre.getBoundingClientRect().height === 0)
                        && (!!shell && getComputedStyle(shell).display !== 'none');
                }""")
                app_js_gate.set()
                assert pre_hidden_mid is True, f"Prerender flash on direct route {rpath}"
                wait_hydrated(pr)
                done_info = pr.evaluate("""() => ({
                    path: window.location.pathname,
                    overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
                    shellRemoved: !document.getElementById('sensoory-boot-shell'),
                    prerenderRemoved: !document.getElementById('sensoory-seo-prerender'),
                    textLen: document.querySelector('#app main')?.innerText?.trim()?.length || 0,
                })""")
                assert not done_info["overflow"] and done_info["shellRemoved"] and done_info["prerenderRemoved"] and done_info["textLen"] > 40, (rpath, done_info)
                report["directRoutes"][rpath] = done_info

            # Test Refresh, SPA Profile, FAQ/Guidelines, and Back button
            pr.reload(wait_until="domcontentloaded")
            wait_hydrated(pr)
            pr.evaluate("() => window.Sensoory.navigate('profile')")
            pr.wait_for_timeout(380)
            pr.evaluate("() => window.Sensoory.navigate('guidelines')")
            pr.wait_for_timeout(380)
            pr.evaluate("() => window.history.back()")
            pr.wait_for_timeout(450)
            back_path = pr.evaluate("() => window.location.pathname")
            assert "/profile" in back_path, f"Back button failed: {back_path}"

            # Test core interactive flows on desktop (feeling chip, search, sign-in modal)
            pr.evaluate("() => window.Sensoory.navigate('home')")
            pr.wait_for_timeout(380)
            pr.click('[data-mood-chip="calm"]')
            pr.wait_for_timeout(100)
            chip_ok = pr.evaluate("""() => ({
                ariaPressed: document.querySelector('[data-mood-chip="calm"]')?.getAttribute('aria-pressed'),
                hasRipple: document.querySelector('[data-mood-chip="calm"]')?.classList.contains('sensoory-mood-ripple'),
            })""")
            assert chip_ok["ariaPressed"] == "true" and chip_ok["hasRipple"], chip_ok

            pr.focus("#global-search-input")
            pr.fill("#global-search-input", "rain")
            pr.wait_for_timeout(240)
            srch_ok = pr.evaluate("() => !!document.querySelector('#app #global-search-dropdown > div')")
            assert srch_ok, "Search dropdown missing"
            pr.evaluate("() => window.Sensoory.clearGlobalSearch()")

            pr.evaluate("() => window.Sensoory.openAuthModal('signin')")
            pr.wait_for_timeout(260)
            auth_ok = pr.evaluate("() => !!document.querySelector('#modal-root > div.fixed > div.bg-white')")
            assert auth_ok, "Sign-in modal missing"
            pr.evaluate("() => window.Sensoory.closeModal()")
            report["interactions"]["desktop"] = {"chip": chip_ok, "search": srch_ok, "signIn": auth_ok, "backPath": back_path}
            ctx_r.close()

            # 5. Responsive Width Matrix: 360, 390, 430, 768, 1440px (plus mobile Plus sheet & bottom nav)
            for w, h in [(360, 800), (390, 844), (430, 932), (768, 1024), (1440, 900)]:
                ctx_w = browser.new_context(viewport={"width": w, "height": h})
                ctx_w.route("**/*", make_route_handler(forbidden_requests))
                pw = ctx_w.new_page()
                pw.on("pageerror", lambda e, vw=w: errors.append(f"w{vw}: {e}"))
                pw.goto(f"{BASE}/", wait_until="domcontentloaded", timeout=20000)
                wait_hydrated(pw)
                wm = pw.evaluate("""(vw) => {
                    const overflow = document.documentElement.scrollWidth > window.innerWidth + 1;
                    const nav = document.querySelector('nav[aria-label="Mobile navigation"]');
                    const navVis = nav ? getComputedStyle(nav).display !== 'none' : false;
                    let truncated = [];
                    let minTap = 999;
                    if (navVis) {
                        for (const it of [...nav.children]) {
                            const r = it.getBoundingClientRect();
                            if (r.height < minTap) minTap = Math.round(r.height);
                            const lbl = it.querySelector('span.text-\\\\[10px\\\\]');
                            if (lbl && lbl.scrollWidth > lbl.clientWidth + 2) truncated.push(lbl.textContent.trim());
                        }
                    }
                    return {
                        width: vw,
                        overflow,
                        shellRemoved: !document.getElementById('sensoory-boot-shell'),
                        prerenderRemoved: !document.getElementById('sensoory-seo-prerender'),
                        mobileNavVisible: navVis,
                        mobileNavCount: navVis ? nav.children.length : 0,
                        mobileNavMinTap: navVis ? minTap : null,
                        truncated,
                    };
                }""", w)
                assert not wm["overflow"] and wm["shellRemoved"] and wm["prerenderRemoved"], wm
                if w < 768:
                    assert wm["mobileNavVisible"] and wm["mobileNavCount"] == 5 and len(wm["truncated"]) == 0 and wm["mobileNavMinTap"] >= 44, wm
                if w == 390:
                    pw.evaluate("() => window.Sensoory.openPlusSheet()")
                    pw.wait_for_timeout(280)
                    plus_ok = pw.evaluate("() => !!document.querySelector('#modal-root > div.fixed > div.bg-white') && document.documentElement.scrollWidth <= window.innerWidth + 1")
                    assert plus_ok, "Mobile Plus sheet failed"
                    pw.evaluate("() => window.Sensoory.closeModal()")
                    report["interactions"]["mobilePlusSheet390"] = plus_ok
                report["widths"][str(w)] = wm
                ctx_w.close()

            browser.close()
    finally:
        app_js_gate.set()
        srv.shutdown()
        srv.server_close()

    assert len(forbidden_requests) == 0, f"Forbidden CDN requests: {forbidden_requests}"
    assert len(errors) == 0, f"Runtime JS errors: {errors}"

    with open(os.path.join(OUT_DIR, "report.json"), "w", encoding="utf-8") as f:
        json.dump(report, f, indent=2)
    print(json.dumps(report, indent=2))


if __name__ == "__main__":
    main()

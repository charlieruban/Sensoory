#!/usr/bin/env python3
"""
Phase 1B end-to-end verification suite against real compiled dist/ output
(real compiled tailwind.min.css, real self-hosted WOFF2 fonts, real bundled
Firebase 11.6.1 ESM, real local icons.js — zero Tailwind/font/icon shims).
"""
import json
import os
import re
import subprocess
import sys
import time
import zlib
from playwright.sync_api import sync_playwright

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DIST_DIR = os.path.join(REPO_ROOT, "dist")
SHOTS_DIR = os.environ.get("PHASE1B_SCREENSHOTS_DIR", os.path.join(REPO_ROOT, ".ci-screenshots"))
PORT = 8772
BASE = f"http://127.0.0.1:{PORT}"

FORBIDDEN_CDN_PATTERNS = (
    "cdn.tailwindcss.com",
    "fonts.googleapis.com",
    "fonts.gstatic.com",
    "gstatic.com/firebasejs",
    "unpkg.com",
)


def audit_dist_files():
    html_files = []
    for root, _, files in os.walk(DIST_DIR):
        for fn in files:
            if fn.endswith(".html"):
                html_files.append(os.path.join(root, fn))

    ga_wrong = 0
    gtm = 0
    noindex = 0
    bad_links = 0
    bad_jsonld = 0
    cdn_leaks = 0
    missing_local_assets = 0
    missing_social_image = 0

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
        if any(pat in s for pat in FORBIDDEN_CDN_PATTERNS):
            cdn_leaks += 1
        if (
            not re.search(r'href="/tailwind\.min\.css\?v=[0-9a-f]{8}"', s)
            or not re.search(r'href="/fonts\.css\?v=[0-9a-f]{8}"', s)
            or not re.search(r'src="/icons\.js\?v=[0-9a-f]{8}"', s)
            or not re.search(r'href="/vendor/firebase\.bundle\.js\?v=[0-9a-f]{8}"', s)
        ):
            missing_local_assets += 1
        if (
            'property="og:image" content="https://sensoory.com/og-image.jpg"' not in s
            or 'property="og:image:width" content="1200"' not in s
            or 'property="og:image:height" content="630"' not in s
            or 'property="og:image:alt" content="Sensoory. Movies have Letterboxd. Feelings have Sensoory."' not in s
            or 'name="twitter:card" content="summary_large_image"' not in s
            or 'name="twitter:image" content="https://sensoory.com/og-image.jpg"' not in s
            or 'name="twitter:image:alt" content="Sensoory. Movies have Letterboxd. Feelings have Sensoory."' not in s
        ):
            missing_social_image += 1
        for m in re.finditer(r'href="(/[^"#?]*)"', s):
            h = m.group(1)
            if h == "/" or re.search(r"\.[a-z0-9]{2,5}$", h, re.I):
                continue
            if not h.endswith("/"):
                bad_links += 1
        for m in re.finditer(r'<script type="application/ld\+json">([\s\S]*?)</script>', s):
            try:
                json.loads(m.group(1))
            except Exception:
                bad_jsonld += 1

    og_img_path = os.path.join(DIST_DIR, "og-image.jpg")
    assert os.path.isfile(og_img_path), "dist/og-image.jpg missing"
    og_img_bytes = open(og_img_path, "rb").read()
    assert og_img_bytes[:2] == b"\xff\xd8" and len(og_img_bytes) > 10000, "dist/og-image.jpg invalid JPEG"

    sitemap = open(os.path.join(DIST_DIR, "sitemap.xml"), "r", encoding="utf-8").read()
    locs = re.findall(r"<loc>(.*?)</loc>", sitemap)
    sw_txt = open(os.path.join(DIST_DIR, "sw.js"), "r", encoding="utf-8").read()

    def sz(rel):
        b = open(os.path.join(DIST_DIR, rel), "rb").read()
        return {"raw": len(b), "gzip": len(zlib.compress(b, 9))}

    fonts_dir = os.path.join(DIST_DIR, "fonts")
    font_files = sorted(os.listdir(fonts_dir))
    font_total_raw = sum(os.path.getsize(os.path.join(fonts_dir, fn)) for fn in font_files)

    audit = {
        "htmlFiles": len(html_files),
        "sitemapUrls": len(locs),
        "sitemapNonTrailing": sum(1 for u in locs if not u.endswith("/")),
        "gaWrong": ga_wrong,
        "gtm": gtm,
        "noindex": noindex,
        "badLinks": bad_links,
        "badJsonLd": bad_jsonld,
        "cdnLeaks": cdn_leaks,
        "missingLocalAssets": missing_local_assets,
        "missingSocialImage": missing_social_image,
        "ogImageBytes": len(og_img_bytes),
        "swCacheV7": ("sensoory-v8-" in sw_txt or "sensoory-v7-" in sw_txt),
        "swPrecachesAll": all(
            token in sw_txt
            for token in (
                "/fonts.css?v=",
                "/tailwind.min.css?v=",
                "/icons.js?v=",
                "/vendor/firebase.bundle.js?v=",
                "/fonts/inter-latin-400-normal.woff2?v=",
                "/fonts/plus-jakarta-sans-latin-700-normal.woff2?v=",
            )
        ),
        "sizes": {
            "tailwindMinCss": sz("tailwind.min.css"),
            "fontsCss": sz("fonts.css"),
            "appCss": sz("app.css"),
            "mobileAdaptiveCss": sz("mobile-adaptive.css"),
            "iconsJs": sz("icons.js"),
            "appJsMinified": sz("app.js"),
            "firebaseBundleJs": sz("vendor/firebase.bundle.js"),
            "sensoryEngineJs": sz("sensory-engine.js"),
            "fontsWoff2Count": len(font_files),
            "fontsWoff2RawTotal": font_total_raw,
        },
    }
    assert audit["sitemapUrls"] == 51 and audit["sitemapNonTrailing"] == 0, audit
    assert audit["gaWrong"] == 0 and audit["gtm"] == 0 and audit["noindex"] == 0, audit
    assert audit["badLinks"] == 0 and audit["badJsonLd"] == 0, audit
    assert audit["cdnLeaks"] == 0 and audit["missingLocalAssets"] == 0 and audit["missingSocialImage"] == 0, audit
    assert audit["swCacheV7"] and audit["swPrecachesAll"], audit
    return audit


def launch_browser(p):
    chrome_path = "/usr/bin/google-chrome"
    if os.path.exists(chrome_path):
        return p.chromium.launch(executable_path=chrome_path, headless=True)
    return p.chromium.launch(headless=True)


def run_browser_checks():
    os.makedirs(SHOTS_DIR, exist_ok=True)
    errors = []
    forbidden_requests = []
    checks = {}

    with sync_playwright() as p:
        browser = launch_browser(p)

        # 1. COLD OFFLINE BOOT (block all external hosts including Tailwind CDN, Google Fonts, gstatic, unpkg)
        ctx_off = browser.new_context(viewport={"width": 1280, "height": 800})

        def route_offline(route):
            url = route.request.url
            if any(pat in url for pat in FORBIDDEN_CDN_PATTERNS):
                forbidden_requests.append(url)
                return route.abort("internetdisconnected")
            if url.startswith(BASE):
                return route.continue_()
            return route.abort("internetdisconnected")

        ctx_off.route("**/*", route_offline)
        page = ctx_off.new_page()
        page.on("pageerror", lambda e: errors.append(f"offline pageerror: {e}"))
        page.goto(f"{BASE}/", wait_until="networkidle")
        page.wait_for_selector("header")
        page.wait_for_timeout(400)

        # Verify real compiled Tailwind CSS & self-hosted fonts loaded cleanly with zero unstyled flash
        style_check = page.evaluate("""async () => {
          await document.fonts.ready;
          const loadedFonts = [...document.fonts].filter((f) => f.status === 'loaded').map((f) => `${f.family}:${f.weight}`);
          const bodyBg = getComputedStyle(document.body).backgroundColor;
          const header = document.querySelector('header');
          const headerPos = header ? getComputedStyle(header).position : '';
          const h1 = document.querySelector('h1');
          const h1Size = h1 ? parseFloat(getComputedStyle(h1).fontSize) : 0;
          const h1Font = h1 ? getComputedStyle(h1).fontFamily : '';
          const diag = window.Sensoory.getRuntimeDiagnostics();
          const svgs = document.querySelectorAll('svg[data-lucide-icon]').length;
          const unreplaced = document.querySelectorAll('i[data-lucide]').length;
          return { loadedFonts, bodyBg, headerPos, h1Size, h1Font, diag, svgs, unreplaced };
        }""")
        assert style_check["headerPos"] == "sticky", f"Compiled Tailwind sticky missing: {style_check}"
        assert style_check["h1Size"] >= 28, f"Compiled Tailwind h1 size wrong: {style_check}"
        assert "Plus Jakarta Sans" in style_check["h1Font"], f"Display font missing: {style_check}"
        assert any("Inter" in f for f in style_check["loadedFonts"]), f"Inter font not loaded: {style_check}"
        assert any("Plus Jakarta Sans" in f for f in style_check["loadedFonts"]), f"Plus Jakarta Sans not loaded: {style_check}"
        assert style_check["svgs"] >= 8 and style_check["unreplaced"] == 0, style_check
        assert style_check["diag"]["seedDataLoaded"] is True and style_check["diag"]["localIcons"] is True
        # Note: local Firebase bundle loads locally even offline on same-origin!
        assert style_check["diag"]["firebaseReady"] is True and style_check["diag"]["firebaseCacheMode"] == "memory"

        # Desktop light screenshot
        page.screenshot(path=os.path.join(SHOTS_DIR, "phase1b_desktop_light.png"))

        # Test Homepage -> Experiences -> Lists -> Calendar -> Stories -> Cold-Pillow Story + Audio Player -> Sign-In -> Rating flow
        for route_name in ["experiences", "lists", "calendar", "blog"]:
            page.evaluate(f"window.Sensoory.navigate('{route_name}')")
            page.wait_for_timeout(180)
            assert page.evaluate("document.querySelectorAll('i[data-lucide]').length === 0")

        page.evaluate("window.Sensoory.navigate('blog-detail', { blogSlug: 'why-does-a-cold-pillow-feel-so-good' })")
        page.wait_for_selector("#story-audio-player")
        page.wait_for_timeout(150)
        audio_plan_len = page.evaluate("window.Sensoory.getStoryAudioPlan('why-does-a-cold-pillow-feel-so-good').chunks.length")
        assert audio_plan_len >= 40, f"Unexpected audio chunks: {audio_plan_len}"

        # Sign-In modal check
        page.evaluate("window.Sensoory.openAuthModal('signin')")
        page.wait_for_selector("#auth-form")
        page.evaluate("window.Sensoory.closeModal()")

        # Rating flow check (guest quick star rating on an experience)
        page.evaluate("window.Sensoory.navigate('experience-detail', { experienceId: 'exp-hand-in-rice' })")
        page.wait_for_timeout(200)
        page.evaluate("window.Sensoory.setExperienceRating('exp-hand-in-rice', 4.5)")
        page.wait_for_timeout(150)
        guest_saved = page.evaluate("JSON.parse(localStorage.getItem('sensoory_guest_actions') || '{}')['exp-hand-in-rice']?.rating")
        assert guest_saved == 4.5, f"Guest rating flow failed: {guest_saved}"
        page.evaluate("localStorage.removeItem('sensoory_guest_actions')")

        # Dark mode desktop screenshot on Home
        page.evaluate("window.Sensoory.navigate('home')")
        page.wait_for_timeout(180)
        page.evaluate("window.Sensoory.toggleTheme()")
        page.wait_for_timeout(350)
        dark_bg = page.evaluate("getComputedStyle(document.body).backgroundColor")
        assert dark_bg == "rgb(20, 20, 19)", f"Dark mode bg mismatch: {dark_bg}"
        page.screenshot(path=os.path.join(SHOTS_DIR, "phase1b_desktop_dark.png"))
        checks["desktop_offline_and_flows"] = {
            "loadedFontsCount": len(style_check["loadedFonts"]),
            "h1Size": style_check["h1Size"],
            "firebaseCacheMode": style_check["diag"]["firebaseCacheMode"],
            "storyAudioChunks": audio_plan_len,
            "guestRatingWorked": True,
            "darkModeBg": dark_bg,
        }
        ctx_off.close()

        # 2. OFFLINE-TO-ONLINE FIREBASE RECONNECTION CHECK (abort local bundle first, then allow & fire 'online')
        ctx_rec = browser.new_context(viewport={"width": 1280, "height": 800})
        bundle_blocked = {"value": True}

        def route_reconnect(route):
            url = route.request.url
            if any(pat in url for pat in FORBIDDEN_CDN_PATTERNS):
                forbidden_requests.append(url)
                return route.abort("internetdisconnected")
            if "/vendor/firebase.bundle.js" in url and bundle_blocked["value"]:
                return route.abort("internetdisconnected")
            if url.startswith(BASE):
                return route.continue_()
            return route.abort("internetdisconnected")

        ctx_rec.route("**/*", route_reconnect)
        pr = ctx_rec.new_page()
        pr.on("pageerror", lambda e: errors.append(f"reconnect pageerror: {e}"))
        pr.goto(f"{BASE}/", wait_until="networkidle")
        pr.wait_for_selector("header")
        pr.wait_for_timeout(250)
        before_rec = pr.evaluate("window.Sensoory.getRuntimeDiagnostics()")
        assert before_rec["firebaseReady"] is False and before_rec["firebaseOfflineMode"] is True

        bundle_blocked["value"] = False
        pr.evaluate("window.dispatchEvent(new Event('online'))")
        pr.wait_for_timeout(500)
        after_rec = pr.evaluate("window.Sensoory.getRuntimeDiagnostics()")
        assert after_rec["firebaseReady"] is True and after_rec["firebaseOfflineMode"] is False
        checks["online_reconnect"] = {"before": before_rec["firebaseCacheMode"], "after": after_rec["firebaseCacheMode"]}
        ctx_rec.close()

        # 3. MOBILE 390x844, MOBILE 375x812, TABLET 820x900 SCREENSHOTS & OVERFLOW
        for label, vw, vh, path_url, filename in [
            ("mobile_390", 390, 844, "/", "phase1b_mobile_390.png"),
            ("mobile_375", 375, 812, "/blog/why-does-a-cold-pillow-feel-so-good/", "phase1b_mobile_375.png"),
            ("tablet_820", 820, 900, "/", "phase1b_tablet_820.png"),
        ]:
            mc = browser.new_context(viewport={"width": vw, "height": vh}, is_mobile=(vw < 600), has_touch=(vw < 600))
            mc.route("**/*", route_offline)
            mp = mc.new_page()
            mp.on("pageerror", lambda e, l=label: errors.append(f"{l} pageerror: {e}"))
            mp.goto(f"{BASE}{path_url}", wait_until="networkidle")
            mp.wait_for_selector("header")
            mp.wait_for_timeout(300)
            metrics = mp.evaluate("""() => {
              const nav = document.querySelector('nav[aria-label="Mobile navigation"]');
              return {
                overflow: document.documentElement.scrollWidth > window.innerWidth,
                navDisplay: nav ? getComputedStyle(nav).display : 'none',
                navItems: nav ? nav.children.length : 0,
                unreplacedIcons: document.querySelectorAll('i[data-lucide]').length
              };
            }""")
            assert metrics["overflow"] is False, f"{label} overflow: {metrics}"
            assert metrics["navDisplay"] == "flex" and metrics["navItems"] == 5, f"{label} nav issue: {metrics}"
            assert metrics["unreplacedIcons"] == 0, f"{label} unreplaced icons: {metrics}"
            mp.screenshot(path=os.path.join(SHOTS_DIR, filename))
            checks[label] = metrics
            mc.close()

        browser.close()

    assert len(forbidden_requests) == 0, f"Forbidden external CDN requests detected: {forbidden_requests}"
    assert len(errors) == 0, f"Runtime JS errors detected: {errors}"
    return {"checks": checks, "forbiddenRequests": len(forbidden_requests), "errors": errors}


if __name__ == "__main__":
    audit = audit_dist_files()
    srv = subprocess.Popen(
        [sys.executable, "-m", "http.server", str(PORT), "--directory", DIST_DIR, "--bind", "127.0.0.1"],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    try:
        time.sleep(0.8)
        browser_res = run_browser_checks()
    finally:
        srv.terminate()
        srv.wait(timeout=5)

    report = {"audit": audit, "browser": browser_res}
    out_json = os.environ.get("PHASE1B_REPORT_JSON")
    if out_json:
        with open(out_json, "w", encoding="utf-8") as f:
            json.dump(report, f, indent=2)
    print(json.dumps(report, indent=2))

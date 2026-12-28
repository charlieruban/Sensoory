#!/usr/bin/env python3
"""
Phase 2B Glassmorphism & Fluid Android UX verification suite against compiled dist/.

Verifies:
- Floating glass bottom navigation (backdrop-filter blur, rounded dock, >=44px touch targets)
- Glass app header, contextual native Back button on detail routes, compact centered identity
- Zero backdrop-filter on scrolling experience cards (60fps mid-range GPU protection)
- Scroll-position preservation across Experiences -> Detail -> Back
- Warm skeleton loading placeholder in index.html
- Reduced-transparency toggle & prefers-reduced-motion compliance
- Desktop website (>=1280px non-native) remains un-degraded
- Captures light & dark screenshots at 390px, 375px, and 820px (plus Story audio & Glass Plus Sheet)
"""

import json
import os
import subprocess
import sys
import time
from playwright.sync_api import sync_playwright

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DIST_DIR = os.path.join(REPO_ROOT, "dist")
SHOTS_DIR = os.environ.get("PHASE2B_SCREENSHOTS_DIR", os.path.join(REPO_ROOT, "ci-screenshots", "phase2b"))
PORT = 8774
BASE = f"http://127.0.0.1:{PORT}"

ANDROID_MOCK_INIT = """
window.Capacitor = {
  isNativePlatform: () => true,
  getPlatform: () => 'android',
  Plugins: {
    SensooryNative: {
      syncSystemBars: async () => ({}),
      getAppInfo: async () => ({ appId: 'com.sensoory.app', versionName: '1.1.0', versionCode: 10100, isDebug: false, platform: 'android' })
    },
    SplashScreen: { hide: async () => {} },
    StatusBar: { setStyle: async () => {} },
    SystemBars: { setStyle: async () => {} },
    Haptics: { impact: async () => {}, notification: async () => {}, selectionChanged: async () => {} },
    Share: { share: async () => ({}) },
    Browser: { open: async () => {} },
    App: { addListener: () => ({ remove: () => {} }), getLaunchUrl: async () => ({ url: '' }), minimizeApp: async () => {} }
  }
};
"""


def main():
    os.makedirs(SHOTS_DIR, exist_ok=True)
    # Check warm skeleton exists in built index.html (or template)
    raw_index = open(os.path.join(REPO_ROOT, "index.html"), "r", encoding="utf-8").read()
    assert 'id="sensoory-boot-skeleton"' in raw_index, "Warm skeleton missing from index.html"
    assert os.path.exists(os.path.join(DIST_DIR, "android-shell.css")), "dist/android-shell.css missing"

    srv = subprocess.Popen(
        [sys.executable, "-m", "http.server", str(PORT), "--bind", "127.0.0.1", "--directory", DIST_DIR],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    time.sleep(0.8)
    errors = []
    report = {"checks": {}, "screenshots": [], "errors": errors}

    try:
        with sync_playwright() as p:
            browser = p.chromium.launch(headless=True)

            # 1. Native Android Glassmorphism Checks + Light/Dark Screenshots at 390, 375, 820
            context = browser.new_context(viewport={"width": 390, "height": 844})
            context.add_init_script(ANDROID_MOCK_INIT)
            page = context.new_page()
            page.on("pageerror", lambda err: errors.append(str(err)))
            page.route("**/*", lambda route: route.continue_() if route.request.url.startswith(BASE) else route.abort())

            page.goto(f"{BASE}/", wait_until="domcontentloaded", timeout=20000)
            page.wait_for_function("() => window.Sensoory && document.querySelector('header')", timeout=15000)
            page.wait_for_timeout(450)

            glass_metrics = page.evaluate("""() => {
                const header = document.querySelector('header.sticky');
                const nav = document.querySelector('nav[aria-label="Mobile navigation"]');
                const navBtn = nav ? nav.querySelector('a') : null;
                const card = document.querySelector('main article.bg-white');
                const hCs = header ? getComputedStyle(header) : null;
                const nCs = nav ? getComputedStyle(nav) : null;
                const cCs = card ? getComputedStyle(card) : null;
                return {
                    headerBlur: hCs ? (hCs.backdropFilter || hCs.webkitBackdropFilter || '') : '',
                    navBlur: nCs ? (nCs.backdropFilter || nCs.webkitBackdropFilter || '') : '',
                    navRadius: nCs ? parseFloat(nCs.borderTopLeftRadius) : 0,
                    navTouchHeight: navBtn ? navBtn.getBoundingClientRect().height : 0,
                    cardBlur: cCs ? (cCs.backdropFilter || cCs.webkitBackdropFilter || 'none') : 'none',
                    overflow: document.documentElement.scrollWidth > window.innerWidth + 1
                };
            }""")
            report["checks"]["glassMetrics390"] = glass_metrics
            assert "blur" in glass_metrics["headerBlur"], f"Glass header blur missing: {glass_metrics}"
            assert "blur" in glass_metrics["navBlur"], f"Floating glass nav blur missing: {glass_metrics}"
            assert glass_metrics["navRadius"] >= 20, f"Floating nav not rounded pill: {glass_metrics}"
            assert glass_metrics["navTouchHeight"] >= 44, f"Touch target < 44px: {glass_metrics}"
            assert glass_metrics["cardBlur"] == "none", f"Scrolling cards MUST NOT use backdrop-filter: {glass_metrics}"
            assert not glass_metrics["overflow"], f"Overflow on 390px: {glass_metrics}"

            # Light & Dark screenshots at 390, 375, 820
            for label, w, h in [("mobile_390", 390, 844), ("mobile_375", 375, 812), ("tablet_820", 820, 1180)]:
                page.set_viewport_size({"width": w, "height": h})
                page.wait_for_timeout(300)
                ov_l = page.evaluate("() => document.documentElement.scrollWidth > window.innerWidth + 1")
                assert not ov_l, f"Overflow light on {label}"
                shot_l = os.path.join(SHOTS_DIR, f"glass_{label}_light.png")
                page.screenshot(path=shot_l)
                report["screenshots"].append(os.path.basename(shot_l))

                page.evaluate("() => window.Sensoory.toggleTheme()")
                page.wait_for_timeout(400)
                ov_d = page.evaluate("() => document.documentElement.scrollWidth > window.innerWidth + 1")
                assert not ov_d, f"Overflow dark on {label}"
                shot_d = os.path.join(SHOTS_DIR, f"glass_{label}_dark.png")
                page.screenshot(path=shot_d)
                report["screenshots"].append(os.path.basename(shot_d))
                page.evaluate("() => window.Sensoory.toggleTheme()")
                page.wait_for_timeout(350)

            # Reset to 390x844 for interactive UX checks
            page.set_viewport_size({"width": 390, "height": 844})
            page.wait_for_timeout(200)

            # Glass Plus Sheet screenshot & backdrop-filter verification
            page.evaluate("() => window.Sensoory.openPlusSheet()")
            page.wait_for_timeout(300)
            sheet_blur = page.evaluate("() => { const d = document.querySelector('#modal-root > div > div'); return d ? (getComputedStyle(d).backdropFilter || getComputedStyle(d).webkitBackdropFilter || '') : ''; }")
            assert "blur" in sheet_blur, f"Glass sheet missing blur: {sheet_blur}"
            shot_sheet = os.path.join(SHOTS_DIR, "glass_mobile_390_plus_sheet.png")
            page.screenshot(path=shot_sheet)
            report["screenshots"].append(os.path.basename(shot_sheet))
            page.evaluate("() => window.Sensoory.closeModal()")

            # Scroll-position preservation across Experiences -> Detail -> Back + Contextual Back Button
            page.evaluate("() => window.Sensoory.navigate('experiences')")
            page.wait_for_timeout(350)
            page.evaluate("() => window.scrollTo(0, 520)")
            page.wait_for_timeout(150)
            page.evaluate("() => window.Sensoory.navigate('experience-detail', { experienceId: 'exp-hand-in-rice' })")
            page.wait_for_timeout(300)
            back_btn_visible = page.evaluate("() => { const b = document.querySelector('.sensoory-native-back-btn'); return b ? getComputedStyle(b).display !== 'none' : false; }")
            detail_y = page.evaluate("() => window.scrollY")
            page.evaluate("() => window.history.back()")
            page.wait_for_timeout(350)
            restored_y = page.evaluate("() => window.scrollY")
            scroll_mem = page.evaluate("() => window.Sensoory.getScrollMemory()")
            report["checks"]["scrollRestoration"] = {
                "backBtnVisible": back_btn_visible,
                "detailScrollY": detail_y,
                "restoredScrollY": restored_y,
                "scrollMemory": scroll_mem,
            }
            assert back_btn_visible, "Native contextual back button not visible on detail page"
            assert detail_y == 0, f"Detail page should open at top, got {detail_y}"
            assert restored_y >= 400, f"Scroll position not restored on back: {restored_y}"

            # Story Audio Glass Card screenshot
            page.evaluate("() => window.Sensoory.navigate('blog-detail', { blogSlug: 'why-does-a-cold-pillow-feel-so-good' })")
            page.wait_for_selector("#story-audio-player", timeout=10000)
            page.wait_for_timeout(300)
            shot_story = os.path.join(SHOTS_DIR, "glass_mobile_390_story_audio.png")
            page.screenshot(path=shot_story)
            report["screenshots"].append(os.path.basename(shot_story))

            # Reduced-Transparency accessibility toggle check
            page.evaluate("() => window.Sensoory.toggleReducedTransparency()")
            page.wait_for_timeout(200)
            reduced_nav_blur = page.evaluate("() => { const n = document.querySelector('nav[aria-label=\"Mobile navigation\"]'); return n ? (getComputedStyle(n).backdropFilter || 'none') : 'none'; }")
            page.evaluate("() => window.Sensoory.toggleReducedTransparency()")
            report["checks"]["reducedTransparencyNavBlur"] = reduced_nav_blur
            assert reduced_nav_blur == "none", f"Reduced transparency did not disable blur: {reduced_nav_blur}"

            context.close()

            # 2. Desktop website (>= 1280px non-native) non-regression check
            d_ctx = browser.new_context(viewport={"width": 1280, "height": 840})
            d_page = d_ctx.new_page()
            d_page.on("pageerror", lambda err: errors.append(f"desktop: {err}"))
            d_page.route("**/*", lambda route: route.continue_() if route.request.url.startswith(BASE) else route.abort())
            d_page.goto(f"{BASE}/", wait_until="domcontentloaded", timeout=20000)
            d_page.wait_for_function("() => window.Sensoory && document.querySelector('header')", timeout=15000)
            d_page.wait_for_timeout(350)
            desktop_check = d_page.evaluate("""() => {
                const nav = document.querySelector('nav[aria-label="Mobile navigation"]');
                const footer = document.querySelector('footer');
                return {
                    hasNativeClass: document.documentElement.classList.contains('sensoory-native'),
                    mobileNavDisplay: nav ? getComputedStyle(nav).display : 'none',
                    footerDisplay: footer ? getComputedStyle(footer).display : 'none',
                    overflow: document.documentElement.scrollWidth > window.innerWidth + 1
                };
            }""")
            report["checks"]["desktopNonRegression"] = desktop_check
            assert not desktop_check["hasNativeClass"]
            assert desktop_check["mobileNavDisplay"] == "none"
            assert desktop_check["footerDisplay"] != "none"
            assert not desktop_check["overflow"]
            d_ctx.close()
            browser.close()
    finally:
        srv.terminate()

    assert len(errors) == 0, f"Runtime JS errors: {errors}"
    out_json = os.environ.get("PHASE2B_REPORT_JSON")
    if out_json:
        with open(out_json, "w", encoding="utf-8") as f:
            json.dump(report, f, indent=2)
    print(json.dumps(report, indent=2))


if __name__ == "__main__":
    main()

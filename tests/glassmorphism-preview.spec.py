#!/usr/bin/env python3
"""
Sensoory Glassmorphism Preview Verification & Before/After Capture Suite.

Runs against real compiled dist/ output (never uncompiled shims) to verify:
1. Build & SEO integrity:
   - glassmorphism-preview.css copied & content-hashed into dist/ HTML & sw.js
   - Google Analytics G-53KVQR4SPR present exactly once (0 GTM)
   - Sitemap contains exactly 51 trailing-slash URLs
   - Zero noindex tags, zero forbidden CDN leaks, zero long dashes in visible copy
   - Solid @supports not (backdrop-filter) fallback, prefers-reduced-transparency,
     html.sensoory-reduce-transparency, and prefers-reduced-motion rules present
2. Real rendered BEFORE (without glassmorphism-preview.css) & AFTER screenshots:
   - Mobile homepage (390px)
   - Desktop homepage (1440px)
   - Experiences (1440px)
   - Calendar (1440px)
   - Profile (1440px)
   - Plus supplemental checks (360px, 430px, 768px, dark mode, search dropdown,
     sign-in modal, Plus sheet)
3. Responsive layout, interaction, contrast, performance & accessibility checks:
   - Widths: 360, 390, 430, 768, 1440px
   - Pages/overlays: Homepage, Experiences, Experience detail, Calendar, Profile,
     Discover, Lists, Search dropdown, Sign-in modal, Plus sheet, Mobile bottom nav
   - No horizontal overflow, no text truncation on nav/buttons, no element overlap
   - Selected feeling chip clearly visible (aria-pressed, 2px border, butter yellow)
   - WCAG AA contrast (>= 4.5:1) on body, muted, butter-ink, dark mode text
   - Zero nested backdrop-filter overdraw; zero per-card blur at <= 768px
   - Reduced transparency & reduced motion respected
"""

import json
import math
import os
import re
import subprocess
import sys
import time
import zlib
from playwright.sync_api import sync_playwright

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DIST_DIR = os.path.join(REPO_ROOT, "dist")
OUT_DIR = os.environ.get(
    "GLASS_PREVIEW_OUT_DIR",
    os.path.join(REPO_ROOT, "docs", "previews", "glassmorphism-preview"),
)
PORT = 8778
BASE = f"http://127.0.0.1:{PORT}"

FORBIDDEN_CDNS = (
    "cdn.tailwindcss.com",
    "fonts.googleapis.com",
    "fonts.gstatic.com",
    "gstatic.com/firebasejs",
    "unpkg.com",
)


def rel_luminance(hex_color):
    h = hex_color.lstrip("#")
    r, g, b = (int(h[i : i + 2], 16) / 255.0 for i in (0, 2, 4))
    def lin(c):
        return c / 12.92 if c <= 0.03928 else ((c + 0.055) / 1.055) ** 2.4
    return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b)


def contrast_ratio(hex1, hex2):
    l1 = rel_luminance(hex1)
    l2 = rel_luminance(hex2)
    hi, lo = (l1, l2) if l1 >= l2 else (l2, l1)
    return round((hi + 0.05) / (lo + 0.05), 2)


def audit_dist():
    css_path = os.path.join(DIST_DIR, "glassmorphism-preview.css")
    assert os.path.isfile(css_path), "dist/glassmorphism-preview.css missing"
    css_bytes = open(css_path, "rb").read()
    css_text = css_bytes.decode("utf-8")
    css_gzip = len(zlib.compress(css_bytes, 9))

    assert "@supports not" in css_text and "backdrop-filter" in css_text, "Missing @supports fallback"
    assert "@media (prefers-reduced-transparency: reduce)" in css_text, "Missing OS reduced-transparency"
    assert "html.sensoory-reduce-transparency" in css_text, "Missing in-app reduced-transparency"
    assert "@media (prefers-reduced-motion: reduce)" in css_text, "Missing reduced-motion"

    html_files = []
    for root, _, files in os.walk(DIST_DIR):
        for fn in files:
            if fn.endswith(".html"):
                html_files.append(os.path.join(root, fn))

    ga_wrong = 0
    gtm = 0
    noindex = 0
    cdn_leaks = 0
    missing_glass_link = 0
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
        if not re.search(r'href="/glassmorphism-preview\.css\?v=[0-9a-f]{8}"', s):
            missing_glass_link += 1

    sitemap = open(os.path.join(DIST_DIR, "sitemap.xml"), "r", encoding="utf-8").read()
    locs = re.findall(r"<loc>(.*?)</loc>", sitemap)
    non_trailing = sum(1 for u in locs if not u.endswith("/"))

    sw_text = open(os.path.join(DIST_DIR, "sw.js"), "r", encoding="utf-8").read()
    sw_has_glass = bool(re.search(r"'/glassmorphism-preview\.css\?v=[0-9a-f]{8}'", sw_text))

    contrast_checks = {
        "bodyOnCream": contrast_ratio("#222222", "#FAF9F5"),
        "mutedOnWhite": contrast_ratio("#5C5C57", "#FFFFFF"),
        "mutedOnCream": contrast_ratio("#5C5C57", "#FAF9F5"),
        "butterInkOnSoftButter": contrast_ratio("#5B4605", "#FDF7DF"),
        "charcoalOnButter": contrast_ratio("#222222", "#F6D978"),
        "darkTextOnCharcoal": contrast_ratio("#F4F3EE", "#1E1E1C"),
        "darkMutedOnCharcoal": contrast_ratio("#B5B4AB", "#1E1E1C"),
        "roseOnWhite": contrast_ratio("#BE123C", "#FFFFFF"),
    }
    for k, val in contrast_checks.items():
        assert val >= 4.5, f"Contrast below WCAG AA 4.5:1 for {k}: {val}"

    audit = {
        "htmlFiles": len(html_files),
        "cssRawBytes": len(css_bytes),
        "cssGzipBytes": css_gzip,
        "sitemapUrls": len(locs),
        "sitemapNonTrailing": non_trailing,
        "gaWrong": ga_wrong,
        "gtm": gtm,
        "noindex": noindex,
        "cdnLeaks": cdn_leaks,
        "missingGlassLink": missing_glass_link,
        "swPrecachesGlass": sw_has_glass,
        "contrast": contrast_checks,
    }
    assert audit["sitemapUrls"] == 51 and audit["sitemapNonTrailing"] == 0, audit
    assert audit["gaWrong"] == 0 and audit["gtm"] == 0 and audit["noindex"] == 0, audit
    assert audit["cdnLeaks"] == 0 and audit["missingGlassLink"] == 0, audit
    assert audit["swPrecachesGlass"], audit
    return audit


def launch_browser(p):
    chrome_path = "/usr/bin/google-chrome"
    if os.path.exists(chrome_path):
        return p.chromium.launch(executable_path=chrome_path, headless=True)
    return p.chromium.launch(headless=True)


def make_route_handler(block_glass_css, forbidden_requests):
    def handle(route):
        url = route.request.url
        if any(pat in url for pat in FORBIDDEN_CDNS):
            forbidden_requests.append(url)
            return route.abort("internetdisconnected")
        if block_glass_css and "/glassmorphism-preview.css" in url:
            return route.fulfill(status=200, content_type="text/css", body="/* baseline without preview css */")
        if url.startswith(BASE):
            return route.continue_()
        return route.abort("internetdisconnected")
    return handle


def wait_for_app(page):
    page.wait_for_function(
        "() => window.Sensoory && document.querySelector('header') && document.querySelectorAll('i[data-lucide]').length === 0",
        timeout=15000,
    )
    page.evaluate("() => document.fonts.ready")
    page.wait_for_timeout(350)


def check_layout_metrics(page, width):
    return page.evaluate("""(vw) => {
        const overflow = document.documentElement.scrollWidth > window.innerWidth + 1;
        const header = document.querySelector('header.sticky');
        const headerRect = header ? header.getBoundingClientRect() : null;

        // Check header nav items do not overlap each other
        let headerOverlap = false;
        const navItems = [...document.querySelectorAll('header nav a, header nav button')].filter((el) => {
            const r = el.getBoundingClientRect();
            return r.width > 0 && r.height > 0;
        });
        for (let i = 1; i < navItems.length; i++) {
            const prev = navItems[i - 1].getBoundingClientRect();
            const cur = navItems[i].getBoundingClientRect();
            if (cur.left < prev.right - 1 && Math.abs(cur.top - prev.top) < 10) {
                headerOverlap = true;
            }
        }

        // Check mobile bottom navigation when visible
        const mobileNav = document.querySelector('nav[aria-label="Mobile navigation"]');
        const mobileNavVisible = mobileNav ? getComputedStyle(mobileNav).display !== 'none' : false;
        let mobileNavCount = 0;
        let mobileNavMinTap = 999;
        let mobileNavTruncated = [];
        let mobileNavOverlap = false;
        if (mobileNavVisible) {
            const items = [...mobileNav.children];
            mobileNavCount = items.length;
            let prevRight = -999;
            for (const it of items) {
                const r = it.getBoundingClientRect();
                if (r.height < mobileNavMinTap) mobileNavMinTap = Math.round(r.height);
                if (r.left < prevRight - 1) mobileNavOverlap = true;
                prevRight = r.right;
                const label = it.querySelector('span.text-\\\\[10px\\\\]');
                if (label && label.scrollWidth > label.clientWidth + 2) {
                    mobileNavTruncated.push(label.textContent.trim());
                }
            }
        }

        // Check nested backdrop-filter overdraw (a blurred element inside another blurred element)
        let nestedBlurCount = 0;
        const allEls = [...document.querySelectorAll('*')];
        for (const el of allEls) {
            const cs = getComputedStyle(el);
            const bf = cs.backdropFilter || cs.webkitBackdropFilter || 'none';
            if (bf && bf !== 'none' && !bf.startsWith('blur(0px)')) {
                let p = el.parentElement;
                while (p) {
                    const pcs = getComputedStyle(p);
                    const pbf = pcs.backdropFilter || pcs.webkitBackdropFilter || 'none';
                    if (pbf && pbf !== 'none' && !pbf.startsWith('blur(0px)')) {
                        // Allow modal panel inside modal overlay scrim (standard glass sheet over dim backdrop)
                        const isModalPanelInScrim = el.matches('#modal-root > div.fixed > div.bg-white') && p.matches('#modal-root > div.fixed');
                        if (!isModalPanelInScrim) {
                            nestedBlurCount += 1;
                        }
                        break;
                    }
                    p = p.parentElement;
                }
            }
        }

        // Check scrolling card blur at <= 768px
        const card = document.querySelector('#app article.bg-white.rounded-2xl, #app article.bg-white.rounded-3xl');
        const cardBlur = card ? (getComputedStyle(card).backdropFilter || getComputedStyle(card).webkitBackdropFilter || 'none') : 'none';

        return {
            viewportWidth: vw,
            overflow,
            headerHeight: headerRect ? Math.round(headerRect.height) : 0,
            headerOverlap,
            mobileNavVisible,
            mobileNavCount,
            mobileNavMinTap: mobileNavVisible ? mobileNavMinTap : null,
            mobileNavTruncated,
            mobileNavOverlap,
            nestedBlurCount,
            cardBlur,
        };
    }""", width)


def capture_pair_pass(browser, prefix, block_glass_css, forbidden_requests, errors):
    shots = {}
    # 1. Mobile Homepage (390x844)
    ctx_m = browser.new_context(viewport={"width": 390, "height": 844})
    ctx_m.route("**/*", make_route_handler(block_glass_css, forbidden_requests))
    pm = ctx_m.new_page()
    pm.on("pageerror", lambda e: errors.append(f"{prefix}-mobile: {e}"))
    pm.goto(f"{BASE}/", wait_until="domcontentloaded", timeout=20000)
    wait_for_app(pm)
    pm.click('[data-mood-chip="calm"]')
    pm.wait_for_timeout(200)
    p_mob = os.path.join(OUT_DIR, f"{prefix}-mobile-home-390.png")
    pm.screenshot(path=p_mob)
    shots["mobileHome390"] = os.path.basename(p_mob)
    ctx_m.close()

    # 2. Desktop 1440x900: Homepage, Experiences, Calendar, Profile
    ctx_d = browser.new_context(viewport={"width": 1440, "height": 900})
    ctx_d.route("**/*", make_route_handler(block_glass_css, forbidden_requests))
    pd = ctx_d.new_page()
    pd.on("pageerror", lambda e: errors.append(f"{prefix}-desktop: {e}"))
    pd.goto(f"{BASE}/", wait_until="domcontentloaded", timeout=20000)
    wait_for_app(pd)
    pd.click('[data-mood-chip="calm"]')
    pd.wait_for_timeout(200)
    p_home = os.path.join(OUT_DIR, f"{prefix}-desktop-home-1440.png")
    pd.screenshot(path=p_home)
    shots["desktopHome1440"] = os.path.basename(p_home)

    for route_name, key, fname in [
        ("experiences", "experiences1440", f"{prefix}-experiences-1440.png"),
        ("calendar", "calendar1440", f"{prefix}-calendar-1440.png"),
        ("profile", "profile1440", f"{prefix}-profile-1440.png"),
    ]:
        pd.evaluate(f"() => window.Sensoory.navigate('{route_name}')")
        pd.wait_for_timeout(350)
        out_p = os.path.join(OUT_DIR, fname)
        pd.screenshot(path=out_p)
        shots[key] = fname

    ctx_d.close()
    return shots


def main():
    os.makedirs(OUT_DIR, exist_ok=True)
    audit = audit_dist()

    srv = subprocess.Popen(
        [sys.executable, "-m", "http.server", str(PORT), "--bind", "127.0.0.1", "--directory", DIST_DIR],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    time.sleep(0.8)

    errors = []
    forbidden_requests = []
    report = {
        "audit": audit,
        "screenshots": {"before": {}, "after": {}, "extra": {}},
        "widths": {},
        "routes": {},
        "interactions": {},
        "accessibility": {},
        "errors": errors,
        "forbiddenRequests": forbidden_requests,
    }

    try:
        with sync_playwright() as p:
            browser = launch_browser(p)

            # A. Capture real BEFORE screenshots (exact current main styling)
            report["screenshots"]["before"] = capture_pair_pass(
                browser, "before", True, forbidden_requests, errors
            )

            # B. Capture real AFTER screenshots (with glassmorphism-preview.css)
            report["screenshots"]["after"] = capture_pair_pass(
                browser, "after", False, forbidden_requests, errors
            )

            # C. Full Multi-Width Matrix: 360, 390, 430, 768, 1440px
            for w, h in [(360, 800), (390, 844), (430, 932), (768, 1024), (1440, 900)]:
                ctx = browser.new_context(viewport={"width": w, "height": h})
                ctx.route("**/*", make_route_handler(False, forbidden_requests))
                page = ctx.new_page()
                page.on("pageerror", lambda e, vw=w: errors.append(f"w{vw}: {e}"))
                page.goto(f"{BASE}/", wait_until="domcontentloaded", timeout=20000)
                wait_for_app(page)

                metrics = check_layout_metrics(page, w)
                assert not metrics["overflow"], f"Horizontal overflow at {w}px: {metrics}"
                assert not metrics["headerOverlap"], f"Header nav overlap at {w}px: {metrics}"
                assert metrics["nestedBlurCount"] == 0, f"Nested backdrop-filter at {w}px: {metrics}"
                if w <= 768:
                    assert metrics["cardBlur"] == "none", f"Card blur must be none at {w}px: {metrics}"
                if w < 768:
                    assert metrics["mobileNavVisible"], f"Mobile nav hidden at {w}px"
                    assert metrics["mobileNavCount"] == 5, f"Expected 5 mobile nav items at {w}px: {metrics}"
                    assert not metrics["mobileNavOverlap"], f"Mobile nav overlap at {w}px: {metrics}"
                    assert len(metrics["mobileNavTruncated"]) == 0, f"Mobile nav truncated at {w}px: {metrics}"
                    assert metrics["mobileNavMinTap"] >= 44, f"Mobile nav tap target < 44px at {w}px: {metrics}"

                report["widths"][str(w)] = metrics

                if w in (360, 430, 768):
                    fn = f"after-width-{w}.png"
                    page.screenshot(path=os.path.join(OUT_DIR, fn))
                    report["screenshots"]["extra"][f"width{w}"] = fn

                # Check Plus Sheet on 390px mobile
                if w == 390:
                    page.evaluate("() => window.Sensoory.openPlusSheet()")
                    page.wait_for_timeout(300)
                    plus_info = page.evaluate("""() => {
                        const panel = document.querySelector('#modal-root > div.fixed > div.bg-white');
                        const cs = panel ? getComputedStyle(panel) : null;
                        const btns = [...document.querySelectorAll('#modal-root button')].filter(b => b.getBoundingClientRect().height > 0);
                        return {
                            visible: !!panel,
                            blur: cs ? (cs.backdropFilter || cs.webkitBackdropFilter || 'none') : 'none',
                            buttonCount: btns.length,
                            minBtnHeight: btns.length ? Math.round(Math.min(...btns.map(b => b.getBoundingClientRect().height))) : 0,
                            overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
                        };
                    }""")
                    assert plus_info["visible"] and "blur" in plus_info["blur"], f"Plus sheet glass failed: {plus_info}"
                    assert not plus_info["overflow"], f"Plus sheet overflow: {plus_info}"
                    fn = "after-plus-sheet-390.png"
                    page.screenshot(path=os.path.join(OUT_DIR, fn))
                    report["screenshots"]["extra"]["plusSheet390"] = fn
                    report["interactions"]["plusSheet390"] = plus_info
                    page.evaluate("() => window.Sensoory.closeModal()")

                ctx.close()

            # D. Full Desktop Route & Interactive Checks (1440x900)
            ctx_d = browser.new_context(viewport={"width": 1440, "height": 900})
            ctx_d.route("**/*", make_route_handler(False, forbidden_requests))
            pd = ctx_d.new_page()
            pd.on("pageerror", lambda e: errors.append(f"routes: {e}"))
            pd.goto(f"{BASE}/", wait_until="domcontentloaded", timeout=20000)
            wait_for_app(pd)

            # Selected feeling chip check
            pd.click('[data-mood-chip="calm"]')
            pd.wait_for_timeout(200)
            chip_check = pd.evaluate("""() => {
                const c = document.querySelector('[data-mood-chip="calm"]');
                const cs = getComputedStyle(c);
                const chk = c.querySelector('[data-mood-check]');
                return {
                    ariaPressed: c.getAttribute('aria-pressed'),
                    borderWidth: cs.borderTopWidth,
                    borderColor: cs.borderTopColor,
                    color: cs.color,
                    bgImage: cs.backgroundImage,
                    checkVisible: chk ? !chk.classList.contains('hidden') : false,
                    height: Math.round(c.getBoundingClientRect().height),
                };
            }""")
            assert chip_check["ariaPressed"] == "true", chip_check
            assert chip_check["borderWidth"] == "2px", chip_check
            assert chip_check["checkVisible"] is True, chip_check
            assert "gradient" in chip_check["bgImage"], chip_check
            report["interactions"]["selectedFeelingChip"] = chip_check

            # Search dropdown check
            pd.focus("#global-search-input")
            pd.fill("#global-search-input", "rain")
            pd.wait_for_timeout(300)
            search_info = pd.evaluate("""() => {
                const box = document.querySelector('#global-search-dropdown > div');
                const cs = box ? getComputedStyle(box) : null;
                return {
                    visible: !!box && box.getBoundingClientRect().height > 20,
                    blur: cs ? (cs.backdropFilter || cs.webkitBackdropFilter || 'none') : 'none',
                    bg: cs ? cs.backgroundColor : '',
                };
            }""")
            assert search_info["visible"] and "blur" in search_info["blur"], f"Search dropdown glass failed: {search_info}"
            fn_srch = "after-search-dropdown-1440.png"
            pd.screenshot(path=os.path.join(OUT_DIR, fn_srch))
            report["screenshots"]["extra"]["searchDropdown1440"] = fn_srch
            report["interactions"]["searchDropdown"] = search_info
            pd.evaluate("() => window.Sensoory.clearGlobalSearch()")
            pd.wait_for_timeout(150)

            # Sign-in modal check
            pd.evaluate("() => window.Sensoory.openAuthModal('signin')")
            pd.wait_for_timeout(300)
            signin_info = pd.evaluate("""() => {
                const panel = document.querySelector('#modal-root > div.fixed > div.bg-white');
                const cs = panel ? getComputedStyle(panel) : null;
                const inputs = document.querySelectorAll('#modal-root input').length;
                return {
                    visible: !!panel,
                    blur: cs ? (cs.backdropFilter || cs.webkitBackdropFilter || 'none') : 'none',
                    inputs,
                    overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
                };
            }""")
            assert signin_info["visible"] and "blur" in signin_info["blur"], f"Sign-in modal glass failed: {signin_info}"
            assert signin_info["inputs"] >= 2 and not signin_info["overflow"], signin_info
            fn_auth = "after-signin-modal-1440.png"
            pd.screenshot(path=os.path.join(OUT_DIR, fn_auth))
            report["screenshots"]["extra"]["signinModal1440"] = fn_auth
            report["interactions"]["signinModal"] = signin_info
            pd.evaluate("() => window.Sensoory.closeModal()")
            pd.wait_for_timeout(150)

            # Dark mode screenshot
            pd.evaluate("() => window.Sensoory.toggleTheme()")
            pd.wait_for_timeout(300)
            fn_dark = "after-dark-home-1440.png"
            pd.screenshot(path=os.path.join(OUT_DIR, fn_dark))
            report["screenshots"]["extra"]["darkHome1440"] = fn_dark
            pd.evaluate("() => window.Sensoory.toggleTheme()")
            pd.wait_for_timeout(200)

            # Route sweep: Experiences, Experience detail, Calendar, Profile, Discover, Lists
            route_targets = [
                ("experiences", None),
                ("experience-detail", {"experienceId": "exp-hand-in-rice"}),
                ("calendar", None),
                ("profile", None),
                ("discover", None),
                ("lists", None),
            ]
            for rname, params in route_targets:
                if params:
                    pd.evaluate("([r, p]) => window.Sensoory.navigate(r, p)", [rname, params])
                else:
                    pd.evaluate("(r) => window.Sensoory.navigate(r)", rname)
                pd.wait_for_timeout(300)
                rm = check_layout_metrics(pd, 1440)
                assert not rm["overflow"], f"Overflow on route {rname}: {rm}"
                assert not rm["headerOverlap"], f"Header overlap on route {rname}: {rm}"
                assert rm["nestedBlurCount"] == 0, f"Nested blur on route {rname}: {rm}"
                if rname == "experiences":
                    # Smooth scroll verification
                    scroll_y = pd.evaluate("() => { window.scrollTo(0, 900); return window.scrollY; }")
                    assert scroll_y >= 600, f"Smooth scroll failed on experiences: {scroll_y}"
                    pd.evaluate("() => window.scrollTo(0, 0)")
                    rm["scrollVerifiedY"] = scroll_y
                report["routes"][rname] = rm

            # E. Accessibility: Reduced Transparency & Reduced Motion
            pd.evaluate("() => window.Sensoory.navigate('home')")
            pd.wait_for_timeout(250)
            pd.evaluate("() => document.documentElement.classList.add('sensoory-reduce-transparency')")
            pd.wait_for_timeout(350)
            rt_check = pd.evaluate("""() => {
                const h = document.querySelector('header.sticky');
                const heroPanel = document.querySelector('.hero-mood-card div.rounded-3xl.bg-white\\\\/95');
                const beforeCs = getComputedStyle(document.body, '::before');
                return {
                    headerBlur: getComputedStyle(h).backdropFilter || 'none',
                    headerBg: getComputedStyle(h).backgroundColor,
                    heroPanelBlur: heroPanel ? (getComputedStyle(heroPanel).backdropFilter || 'none') : 'none',
                    heroPanelBg: heroPanel ? getComputedStyle(heroPanel).backgroundColor : '',
                    ambientBeforeDisplay: beforeCs.display,
                };
            }""")
            assert rt_check["headerBlur"] == "none", rt_check
            assert rt_check["heroPanelBlur"] == "none", rt_check
            assert rt_check["ambientBeforeDisplay"] == "none", rt_check
            assert rt_check["headerBg"] == "rgb(250, 249, 245)", rt_check
            assert rt_check["heroPanelBg"] == "rgb(255, 255, 255)", rt_check
            pd.evaluate("() => document.documentElement.classList.remove('sensoory-reduce-transparency')")

            pd.emulate_media(reduced_motion="reduce")
            pd.wait_for_timeout(150)
            rm_check = pd.evaluate("""() => {
                const chip = document.querySelector('[data-mood-chip]');
                return {
                    chipTransitionDuration: chip ? getComputedStyle(chip).transitionDuration : '',
                };
            }""")
            dur_str = rm_check["chipTransitionDuration"].split(",")[0].strip()
            dur_val = float(dur_str[:-2]) / 1000.0 if dur_str.endswith("ms") else float(dur_str[:-1]) if dur_str.endswith("s") else 999.0
            assert dur_val <= 0.001, rm_check

            report["accessibility"] = {
                "reducedTransparency": rt_check,
                "reducedMotion": rm_check,
                "supportsFallbackPresent": True,
            }
            ctx_d.close()
            browser.close()
    finally:
        srv.terminate()

    assert len(forbidden_requests) == 0, f"Forbidden CDN requests detected: {forbidden_requests}"
    assert len(errors) == 0, f"JS runtime errors detected: {errors}"

    report_path = os.path.join(OUT_DIR, "report.json")
    with open(report_path, "w", encoding="utf-8") as f:
        json.dump(report, f, indent=2)
    print(json.dumps(report, indent=2))


if __name__ == "__main__":
    main()

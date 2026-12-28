#!/usr/bin/env python3
"""
Sensoory Fluid Motion & Micro-Interactions Verification Suite.

Verifies against real compiled dist/ output:
1. Build, SEO, Analytics & Offline Asset Integrity:
   - dist/motion.css copied, content-hashed in all HTML pages and sw.js
   - Google Analytics G-53KVQR4SPR exactly once (0 GTM), 51 trailing-slash sitemap URLs
   - Zero noindex, zero forbidden CDN requests
2. Fluid Page Transitions & Navigation:
   - View Transitions API active with graceful CSS fallback & non-blocking rapid taps
   - Route transitions across Home, Experiences, Experience detail, Back button,
     Calendar, Profile, Discover, Lists
   - Active nav indicator & stable chrome, zero blank flashes, zero route stalls
3. Tactile Micro-Interactions:
   - Feeling chip tap: emoji spring pop, butter-yellow glass fill, expanding ripple ring,
     SVG checkmark draw-in, saved privately message slide-in, week strip emoji pop,
     zero layout shift, rapid double-tap safe
   - Star rating animations in guided first-run modal and experience detail half-star pills
   - Search dropdown fade+slide, Sign-In modal desktop fade-scale, Plus sheet mobile slide-up
   - Calendar day modal in-place mood selection and post-save day emoji pop
4. Responsive & Accessibility Checks:
   - Widths: 360, 390, 430, 768, 1440px (zero overflow, zero overlap, zero truncation,
     >= 44px mobile nav tap targets, zero card blur at <= 768px)
   - prefers-reduced-motion disables transitions and scroll-reveal hiding
   - html.sensoory-reduce-transparency disables ripples and blur
5. Captures screenshots and animated GIFs (when Pillow is available).
"""

import io
import json
import os
import re
import subprocess
import sys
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
    "FLUID_MOTION_OUT_DIR",
    os.path.join(REPO_ROOT, "docs", "previews", "fluid-motion"),
)
PORT = 8779
BASE = f"http://127.0.0.1:{PORT}"

FORBIDDEN_CDNS = (
    "cdn.tailwindcss.com",
    "fonts.googleapis.com",
    "fonts.gstatic.com",
    "gstatic.com/firebasejs",
    "unpkg.com",
)


def audit_dist():
    css_path = os.path.join(DIST_DIR, "motion.css")
    assert os.path.isfile(css_path), "dist/motion.css missing"
    css_bytes = open(css_path, "rb").read()
    css_text = css_bytes.decode("utf-8")
    css_gzip = len(zlib.compress(css_bytes, 9))

    assert "::view-transition-old(sensoory-main)" in css_text
    assert "::view-transition-new(sensoory-main)" in css_text
    assert "@media (prefers-reduced-motion: reduce)" in css_text
    assert "@media (prefers-reduced-transparency: reduce)" in css_text
    assert "html.sensoory-reduce-transparency" in css_text

    html_files = []
    for root, _, files in os.walk(DIST_DIR):
        for fn in files:
            if fn.endswith(".html"):
                html_files.append(os.path.join(root, fn))

    ga_wrong = 0
    gtm = 0
    noindex = 0
    cdn_leaks = 0
    missing_motion_link = 0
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
        if not re.search(r'href="/motion\.css\?v=[0-9a-f]{8}"', s):
            missing_motion_link += 1

    sitemap = open(os.path.join(DIST_DIR, "sitemap.xml"), "r", encoding="utf-8").read()
    locs = re.findall(r"<loc>(.*?)</loc>", sitemap)
    non_trailing = sum(1 for u in locs if not u.endswith("/"))

    sw_text = open(os.path.join(DIST_DIR, "sw.js"), "r", encoding="utf-8").read()
    sw_has_motion = bool(re.search(r"'/motion\.css\?v=[0-9a-f]{8}'", sw_text))

    audit = {
        "htmlFiles": len(html_files),
        "motionCssRawBytes": len(css_bytes),
        "motionCssGzipBytes": css_gzip,
        "sitemapUrls": len(locs),
        "sitemapNonTrailing": non_trailing,
        "gaWrong": ga_wrong,
        "gtm": gtm,
        "noindex": noindex,
        "cdnLeaks": cdn_leaks,
        "missingMotionLink": missing_motion_link,
        "swPrecachesMotion": sw_has_motion,
    }
    assert audit["sitemapUrls"] == 51 and audit["sitemapNonTrailing"] == 0, audit
    assert audit["gaWrong"] == 0 and audit["gtm"] == 0 and audit["noindex"] == 0, audit
    assert audit["cdnLeaks"] == 0 and audit["missingMotionLink"] == 0, audit
    assert audit["swPrecachesMotion"], audit
    return audit


def launch_browser(p):
    chrome_path = "/usr/bin/google-chrome"
    if os.path.exists(chrome_path):
        return p.chromium.launch(executable_path=chrome_path, headless=True)
    return p.chromium.launch(headless=True)


def make_route_handler(forbidden_requests):
    def handle(route):
        url = route.request.url
        if any(pat in url for pat in FORBIDDEN_CDNS):
            forbidden_requests.append(url)
            return route.abort("internetdisconnected")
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
    page.wait_for_timeout(450)


def save_gif(frames_png_bytes, out_path, durations_ms, max_width=720):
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


def check_layout(page, width):
    return page.evaluate("""(vw) => {
        const overflow = document.documentElement.scrollWidth > window.innerWidth + 1;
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
        const card = document.querySelector('#app article.bg-white.rounded-2xl, #app article.bg-white.rounded-3xl');
        const cardBlur = card ? (getComputedStyle(card).backdropFilter || getComputedStyle(card).webkitBackdropFilter || 'none') : 'none';
        const mainEl = document.querySelector('#app main');
        const mainTextLen = mainEl ? mainEl.innerText.trim().length : 0;
        return {
            viewportWidth: vw,
            overflow,
            headerOverlap,
            mobileNavVisible,
            mobileNavCount,
            mobileNavMinTap: mobileNavVisible ? mobileNavMinTap : null,
            mobileNavTruncated,
            mobileNavOverlap,
            cardBlur,
            mainTextLen,
        };
    }""", width)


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
        "widths": {},
        "transitions": {},
        "microInteractions": {},
        "accessibility": {},
        "captures": [],
        "errors": errors,
        "forbiddenRequests": forbidden_requests,
    }

    try:
        with sync_playwright() as p:
            browser = launch_browser(p)

            # 1. Multi-width responsive check: 360, 390, 430, 768, 1440
            for w, h in [(360, 800), (390, 844), (430, 932), (768, 1024), (1440, 900)]:
                ctx = browser.new_context(viewport={"width": w, "height": h})
                ctx.route("**/*", make_route_handler(forbidden_requests))
                page = ctx.new_page()
                page.on("pageerror", lambda e, vw=w: errors.append(f"w{vw}: {e}"))
                page.goto(f"{BASE}/", wait_until="domcontentloaded", timeout=20000)
                wait_for_app(page)

                m = check_layout(page, w)
                assert not m["overflow"], f"Overflow at {w}px: {m}"
                assert not m["headerOverlap"], f"Header overlap at {w}px: {m}"
                assert m["mainTextLen"] > 50, f"Blank content at {w}px: {m}"
                if w <= 768:
                    assert m["cardBlur"] == "none", f"Card blur must be none at {w}px: {m}"
                if w < 768:
                    assert m["mobileNavVisible"] and m["mobileNavCount"] == 5, m
                    assert not m["mobileNavOverlap"] and len(m["mobileNavTruncated"]) == 0, m
                    assert m["mobileNavMinTap"] >= 44, m
                report["widths"][str(w)] = m

                # Capture Mobile 390px animated flow + Plus sheet slide-up check
                if w == 390:
                    mob_frames = []
                    mob_durs = []
                    mob_frames.append(page.screenshot())
                    mob_durs.append(650)

                    # Feeling chip tap check on mobile (zero layout shift + pop + ripple + SVG check)
                    rect_before = page.eval_on_selector('[data-mood-chip="happy"]', "el => { const r = el.getBoundingClientRect(); return { top: r.top, height: r.height }; }")
                    page.click('[data-mood-chip="happy"]')
                    page.wait_for_timeout(90)
                    mob_frames.append(page.screenshot())
                    mob_durs.append(220)
                    page.wait_for_timeout(160)
                    mob_frames.append(page.screenshot())
                    mob_durs.append(550)
                    chip_mob = page.evaluate("""() => {
                        const btn = document.querySelector('[data-mood-chip="happy"]');
                        const r = btn.getBoundingClientRect();
                        const svg = btn.querySelector('[data-mood-check] svg.sensoory-check-svg');
                        const saved = document.getElementById('today-mood-saved');
                        return {
                            ariaPressed: btn.getAttribute('aria-pressed'),
                            top: r.top,
                            height: r.height,
                            hasSvgCheck: !!svg && !btn.querySelector('[data-mood-check]').classList.contains('hidden'),
                            savedText: saved ? saved.textContent.trim() : '',
                        };
                    }""")
                    assert chip_mob["ariaPressed"] == "true" and chip_mob["hasSvgCheck"], chip_mob
                    assert abs(chip_mob["top"] - rect_before["top"]) <= 1.5, (rect_before, chip_mob)
                    assert abs(chip_mob["height"] - rect_before["height"]) <= 1.5, (rect_before, chip_mob)

                    # Rapid switch to Calm (non-blocking double-tap check)
                    page.click('[data-mood-chip="calm"]')
                    page.wait_for_timeout(110)
                    mob_frames.append(page.screenshot())
                    mob_durs.append(350)
                    page.screenshot(path=os.path.join(OUT_DIR, "motion-mobile-chip-390.png"))
                    report["captures"].append("motion-mobile-chip-390.png")

                    # Mobile Plus sheet slide-up check
                    page.evaluate("() => window.Sensoory.openPlusSheet()")
                    page.wait_for_timeout(320)
                    plus_anim = page.evaluate("""() => {
                        const panel = document.querySelector('#modal-root > div.fixed > div.bg-white');
                        return {
                            visible: !!panel,
                            animName: panel ? getComputedStyle(panel).animationName : '',
                            overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
                        };
                    }""")
                    assert plus_anim["visible"] and "sensoorySheetSlideUp" in plus_anim["animName"], plus_anim
                    assert not plus_anim["overflow"], plus_anim
                    mob_frames.append(page.screenshot())
                    mob_durs.append(700)
                    page.screenshot(path=os.path.join(OUT_DIR, "motion-mobile-plus-390.png"))
                    report["captures"].append("motion-mobile-plus-390.png")
                    report["microInteractions"]["mobilePlusSheet"] = plus_anim
                    page.evaluate("() => window.Sensoory.closeModal()")
                    page.wait_for_timeout(150)

                    # Mobile bottom nav transition Home -> Experiences -> Calendar
                    page.evaluate("() => window.Sensoory.navigate('experiences')")
                    page.wait_for_timeout(420)
                    mob_frames.append(page.screenshot())
                    mob_durs.append(700)
                    page.evaluate("() => window.Sensoory.navigate('calendar')")
                    page.wait_for_timeout(420)
                    mob_frames.append(page.screenshot())
                    mob_durs.append(800)

                    if save_gif(mob_frames, os.path.join(OUT_DIR, "fluid-motion-mobile-390.gif"), mob_durs, max_width=390):
                        report["captures"].append("fluid-motion-mobile-390.gif")

                ctx.close()

            # 2. Desktop 1440px Full Transition, Micro-Interaction, Modal, Search, Star & Calendar Suite
            ctx_d = browser.new_context(viewport={"width": 1440, "height": 900})
            ctx_d.route("**/*", make_route_handler(forbidden_requests))
            pd = ctx_d.new_page()
            pd.on("pageerror", lambda e: errors.append(f"desktop: {e}"))
            pd.goto(f"{BASE}/", wait_until="domcontentloaded", timeout=20000)
            wait_for_app(pd)

            desk_frames = []
            desk_durs = []
            desk_frames.append(pd.screenshot())
            desk_durs.append(650)

            # Feeling chip micro-interaction on desktop (instant ripple, emoji pop, SVG check, week strip pop)
            chip_rect_before = pd.eval_on_selector('[data-mood-chip="happy"]', "el => { const r = el.getBoundingClientRect(); return { top: r.top, height: r.height }; }")
            pd.click('[data-mood-chip="happy"]')
            pd.wait_for_timeout(60)
            chip_live = pd.evaluate("""() => {
                const btn = document.querySelector('[data-mood-chip="happy"]');
                const em = btn.querySelector('[data-mood-emoji]');
                const saved = document.getElementById('today-mood-saved');
                const previewToday = document.querySelector('#mood-calendar-preview [data-preview-day]:last-of-type, [data-preview-day].sensoory-emoji-pop');
                const r = btn.getBoundingClientRect();
                return {
                    ariaPressed: btn.getAttribute('aria-pressed'),
                    hasRipple: btn.classList.contains('sensoory-mood-ripple'),
                    hasEmojiPop: em ? em.classList.contains('sensoory-emoji-pop') : false,
                    hasSvgCheck: !!btn.querySelector('[data-mood-check] svg.sensoory-check-svg'),
                    savedMsgAnim: saved ? saved.classList.contains('sensoory-msg-enter') : false,
                    savedText: saved ? saved.textContent.trim() : '',
                    previewPopped: !!document.querySelector('[data-preview-day].sensoory-emoji-pop'),
                    top: r.top,
                    height: r.height,
                    diag: window.Sensoory.getMotionDiagnostics(),
                };
            }""")
            assert chip_live["ariaPressed"] == "true", chip_live
            assert chip_live["hasRipple"] and chip_live["hasEmojiPop"] and chip_live["hasSvgCheck"], chip_live
            assert chip_live["savedMsgAnim"] and "Happy" in chip_live["savedText"], chip_live
            assert chip_live["previewPopped"], chip_live
            assert abs(chip_live["top"] - chip_rect_before["top"]) <= 1.5, (chip_rect_before, chip_live)
            desk_frames.append(pd.screenshot())
            desk_durs.append(280)
            pd.wait_for_timeout(180)
            desk_frames.append(pd.screenshot())
            desk_durs.append(550)

            # Switch rapidly to Calm to verify non-blocking second tap
            pd.click('[data-mood-chip="calm"]')
            pd.wait_for_timeout(90)
            desk_frames.append(pd.screenshot())
            desk_durs.append(500)
            pd.screenshot(path=os.path.join(OUT_DIR, "motion-desktop-home-1440.png"))
            report["captures"].append("motion-desktop-home-1440.png")
            report["microInteractions"]["feelingChipDesktop"] = chip_live

            # Search dropdown fade+slide check
            pd.focus("#global-search-input")
            pd.fill("#global-search-input", "rain")
            pd.wait_for_timeout(240)
            srch = pd.evaluate("""() => {
                const box = document.querySelector('#app #global-search-dropdown > div');
                return {
                    visible: !!box && box.getBoundingClientRect().height > 20,
                    animName: box ? getComputedStyle(box).animationName : '',
                };
            }""")
            assert srch["visible"] and "sensooryDropdownIn" in srch["animName"], srch
            report["microInteractions"]["searchDropdown"] = srch
            pd.evaluate("() => window.Sensoory.clearGlobalSearch()")
            pd.wait_for_timeout(120)

            # Sign-In modal desktop fade-scale check
            pd.evaluate("() => window.Sensoory.openAuthModal('signin')")
            pd.wait_for_timeout(280)
            signin_anim = pd.evaluate("""() => {
                const panel = document.querySelector('#modal-root > div.fixed > div.bg-white');
                return {
                    visible: !!panel,
                    animName: panel ? getComputedStyle(panel).animationName : '',
                    overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
                };
            }""")
            assert signin_anim["visible"] and "sensooryDialogFadeScale" in signin_anim["animName"], signin_anim
            report["microInteractions"]["signinModalDesktop"] = signin_anim
            pd.evaluate("() => window.Sensoory.closeModal()")
            pd.wait_for_timeout(120)

            # Guided first-run star rating animation check
            pd.evaluate("() => window.Sensoory.openGuidedFirstRun()")
            pd.wait_for_timeout(260)
            pd.click('[data-star="5"]')
            pd.wait_for_timeout(180)
            star_guided = pd.evaluate("""() => ({
                lastStarPop: window.Sensoory.getMotionDiagnostics().lastStarPop,
                poppedCount: document.querySelectorAll('[data-star].sensoory-star-pop').length,
            })""")
            assert star_guided["lastStarPop"] == 5 and star_guided["poppedCount"] >= 1, star_guided
            report["microInteractions"]["guidedStars"] = star_guided
            pd.evaluate("() => window.Sensoory.closeModal()")
            pd.wait_for_timeout(120)

            # Route Transitions: Home -> Experiences -> Experience detail -> Star rate -> Back -> Calendar -> Profile -> Discover -> Lists
            pd.evaluate("() => window.Sensoory.navigate('experiences')")
            pd.wait_for_timeout(420)
            exp_m = check_layout(pd, 1440)
            assert not exp_m["overflow"] and exp_m["mainTextLen"] > 100, exp_m
            desk_frames.append(pd.screenshot())
            desk_durs.append(650)
            pd.screenshot(path=os.path.join(OUT_DIR, "motion-experiences-1440.png"))
            report["captures"].append("motion-experiences-1440.png")

            pd.evaluate("() => window.Sensoory.navigate('experience-detail', { experienceId: 'exp-hand-in-rice' })")
            pd.wait_for_timeout(420)
            pd.click('[data-rating-step="4.5"]')
            pd.wait_for_timeout(120)
            detail_star = pd.evaluate("""() => ({
                lastStarPop: window.Sensoory.getMotionDiagnostics().lastStarPop,
                activePopped: !!document.querySelector('[data-rating-step="4.5"].sensoory-star-pop'),
                overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
            })""")
            assert detail_star["lastStarPop"] == 4.5 and detail_star["activePopped"] and not detail_star["overflow"], detail_star
            desk_frames.append(pd.screenshot())
            desk_durs.append(650)
            pd.screenshot(path=os.path.join(OUT_DIR, "motion-detail-stars-1440.png"))
            report["captures"].append("motion-detail-stars-1440.png")
            report["microInteractions"]["detailStarRating"] = detail_star

            # Browser Back button check (Experience detail -> Experiences)
            pd.evaluate("() => window.history.back()")
            pd.wait_for_timeout(550)
            back_ok = pd.evaluate("() => ({ path: window.location.pathname, h1: document.querySelector('h1')?.textContent?.trim() || '', vtStuck: document.documentElement.classList.contains('sensoory-vt-active') })")
            assert "/experiences" in back_ok["path"] and not back_ok["vtStuck"], back_ok
            report["transitions"]["backButton"] = back_ok

            # Calendar + day modal + emoji pop
            pd.evaluate("() => window.Sensoory.navigate('calendar')")
            pd.wait_for_timeout(420)
            cal_day_sel = pd.evaluate("""() => {
                const btn = document.querySelector('[data-cal-day]');
                return btn ? btn.getAttribute('data-cal-day') : null;
            }""")
            assert cal_day_sel, "Calendar day button missing"
            pd.click(f'[data-cal-day="{cal_day_sel}"]')
            pd.wait_for_timeout(280)
            pd.click('[data-cal-mood="grateful"]')
            pd.wait_for_timeout(120)
            cal_modal_check = pd.evaluate("""() => ({
                hasRipple: !!document.querySelector('[data-cal-mood="grateful"].sensoory-mood-ripple'),
                hasPop: !!document.querySelector('[data-cal-mood="grateful"] [data-mood-emoji].sensoory-emoji-pop'),
            })""")
            assert cal_modal_check["hasRipple"] and cal_modal_check["hasPop"], cal_modal_check
            pd.click('#cal-save-btn')
            pd.wait_for_timeout(140)
            cal_saved_pop = pd.evaluate("(dk) => !!document.querySelector(`[data-cal-day=\"${dk}\"] [data-cal-emoji].sensoory-emoji-pop`)", cal_day_sel)
            assert cal_saved_pop, "Calendar saved day emoji did not pop"
            desk_frames.append(pd.screenshot())
            desk_durs.append(700)
            pd.screenshot(path=os.path.join(OUT_DIR, "motion-calendar-1440.png"))
            report["captures"].append("motion-calendar-1440.png")
            report["microInteractions"]["calendarDaySave"] = {**cal_modal_check, "savedDayPop": cal_saved_pop}

            # Remaining routes: Profile, Discover, Lists
            for rname in ("profile", "discover", "lists"):
                pd.evaluate("(r) => window.Sensoory.navigate(r)", rname)
                pd.wait_for_timeout(380)
                rm = check_layout(pd, 1440)
                assert not rm["overflow"] and rm["mainTextLen"] > 40, (rname, rm)
                report["transitions"][rname] = rm

            # Rapid non-blocking route switching stress test
            pd.evaluate("""() => {
                window.Sensoory.navigate('home');
                setTimeout(() => window.Sensoory.navigate('experiences'), 40);
                setTimeout(() => window.Sensoory.navigate('discover'), 80);
                setTimeout(() => window.Sensoory.navigate('calendar'), 120);
            }""")
            pd.wait_for_timeout(600)
            rapid_res = pd.evaluate("""() => ({
                path: window.location.pathname,
                vtStuck: document.documentElement.classList.contains('sensoory-vt-active'),
                diag: window.Sensoory.getMotionDiagnostics(),
            })""")
            assert "/calendar" in rapid_res["path"] and not rapid_res["vtStuck"], rapid_res
            assert rapid_res["diag"]["supportsViewTransitions"] is True, rapid_res
            assert rapid_res["diag"]["lastTransitionType"] == "view-transition", rapid_res
            report["transitions"]["rapidSwitch"] = rapid_res

            if save_gif(desk_frames, os.path.join(OUT_DIR, "fluid-motion-desktop.gif"), desk_durs, max_width=760):
                report["captures"].append("fluid-motion-desktop.gif")

            # 3. Accessibility: Reduced Motion & Reduced Transparency
            pd.emulate_media(reduced_motion="reduce")
            pd.evaluate("() => window.Sensoory.navigate('home')")
            pd.wait_for_timeout(250)
            pd.click('[data-mood-chip="loved"]')
            pd.wait_for_timeout(120)
            rm_res = pd.evaluate("""() => {
                const diag = window.Sensoory.getMotionDiagnostics();
                const btn = document.querySelector('[data-mood-chip="loved"]');
                const hiddenSections = [...document.querySelectorAll('#app main section')].filter(s => parseFloat(getComputedStyle(s).opacity) < 0.99).length;
                return {
                    reducedMotion: diag.reducedMotion,
                    lastTransitionType: diag.lastTransitionType,
                    rippleSkipped: !btn.classList.contains('sensoory-mood-ripple'),
                    hiddenSections,
                };
            }""")
            assert rm_res["reducedMotion"] is True and rm_res["lastTransitionType"] == "reduced-motion", rm_res
            assert rm_res["rippleSkipped"] is True and rm_res["hiddenSections"] == 0, rm_res

            pd.emulate_media(reduced_motion="no-preference")
            pd.evaluate("() => document.documentElement.classList.add('sensoory-reduce-transparency')")
            pd.wait_for_timeout(200)
            rt_res = pd.evaluate("""() => {
                const btn = document.querySelector('[data-mood-chip="loved"]');
                const afterDisplay = getComputedStyle(btn, '::after').display;
                const headerBlur = getComputedStyle(document.querySelector('header.sticky')).backdropFilter || 'none';
                return { afterDisplay, headerBlur };
            }""")
            assert rt_res["afterDisplay"] == "none" and rt_res["headerBlur"] == "none", rt_res
            pd.evaluate("() => document.documentElement.classList.remove('sensoory-reduce-transparency')")

            report["accessibility"] = {
                "reducedMotion": rm_res,
                "reducedTransparency": rt_res,
            }
            ctx_d.close()
            browser.close()
    finally:
        srv.terminate()

    assert len(forbidden_requests) == 0, f"Forbidden CDN requests: {forbidden_requests}"
    assert len(errors) == 0, f"JS runtime errors: {errors}"

    with open(os.path.join(OUT_DIR, "report.json"), "w", encoding="utf-8") as f:
        json.dump(report, f, indent=2)
    print(json.dumps(report, indent=2))


if __name__ == "__main__":
    main()

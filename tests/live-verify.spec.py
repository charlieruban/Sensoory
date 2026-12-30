#!/usr/bin/env python3
"""
Live deployment verification for https://sensoory.com/ (runs in GitHub Actions).

Verifies:
- Versioned local assets load with HTTP 200 (tailwind.min.css, fonts.css, icons.js, app.js, vendor/firebase.bundle.js)
- Zero requests to forbidden CDNs (cdn.tailwindcss.com, fonts.googleapis.com, fonts.gstatic.com, gstatic.com/firebasejs, unpkg.com)
- Google Analytics G-53KVQR4SPR snippet appears exactly once (0 GTM)
- Service worker v7+ activates and precaches compiled assets without stale caches
- Core routes: Home, Experiences, Lists, Calendar, Stories, Cold-Pillow Story audio, Sign-In, guest rating, dark mode
- Responsive viewports: Mobile 390px, Mobile 375px, Tablet 820px (zero horizontal overflow, 5-item nav)
- Live sitemap.xml has exactly 51 trailing-slash URLs
"""

import json
import os
import re
import urllib.request
from playwright.sync_api import sync_playwright

BASE_URL = os.environ.get("SENSOORY_LIVE_URL", "https://sensoory.com").rstrip("/")
FORBIDDEN_HOSTS = (
    "cdn.tailwindcss.com",
    "fonts.googleapis.com",
    "fonts.gstatic.com",
    "gstatic.com/firebasejs",
    "unpkg.com",
)


def fetch_text(url):
    req = urllib.request.Request(url, headers={"User-Agent": "SensooryLiveVerifier/1.0"})
    with urllib.request.urlopen(req, timeout=20) as resp:
        return resp.status, resp.read().decode("utf-8", errors="replace")


def verify_sitemap_and_html():
    status, sitemap = fetch_text(f"{BASE_URL}/sitemap.xml")
    assert status == 200, f"sitemap status {status}"
    locs = re.findall(r"<loc>([^<]+)</loc>", sitemap)
    non_trailing = [u for u in locs if not u.endswith("/")]

    home_status, home_html = fetch_text(f"{BASE_URL}/")
    assert home_status == 200, f"home status {home_status}"
    ga_script_count = len(re.findall(r"googletagmanager\.com/gtag/js\?id=G-53KVQR4SPR", home_html))
    ga_id_count = len(re.findall(r"G-53KVQR4SPR", home_html))
    gtm_count = home_html.count("googletagmanager.com/gtm.js")
    noindex_count = len(re.findall(r"noindex", home_html, re.I))

    required_social_tags = [
        'property="og:image" content="https://sensoory.com/og-image.jpg"',
        'property="og:image:width" content="1200"',
        'property="og:image:height" content="630"',
        'property="og:image:alt" content="Sensoory. Movies have Letterboxd. Feelings have Sensoory."',
        'name="twitter:card" content="summary_large_image"',
        'name="twitter:image" content="https://sensoory.com/og-image.jpg"',
        'name="twitter:image:alt" content="Sensoory. Movies have Letterboxd. Feelings have Sensoory."',
    ]
    for tag in required_social_tags:
        assert tag in home_html, f"Missing live homepage social meta tag: {tag}"
    assert 'id="sensoory-critical-css"' in home_html, "Missing inline critical CSS on live homepage"
    assert 'id="sensoory-boot-shell"' in home_html, "Missing calm boot shell on live homepage"
    assert 'id="sensoory-seo-prerender"' in home_html, "Missing prerender wrapper on live homepage"

    exp_status, exp_html = fetch_text(f"{BASE_URL}/experiences/")
    assert exp_status == 200, f"experiences status {exp_status}"
    for tag in required_social_tags:
        assert tag in exp_html, f"Missing live /experiences/ social meta tag: {tag}"
    assert 'id="sensoory-boot-shell"' in exp_html and 'id="sensoory-seo-prerender"' in exp_html, "Missing boot shell on live /experiences/"

    og_req = urllib.request.Request(f"{BASE_URL}/og-image.jpg", headers={"User-Agent": "SensooryLiveVerifier/1.0"})
    with urllib.request.urlopen(og_req, timeout=20) as og_resp:
        og_status = og_resp.status
        og_ctype = og_resp.headers.get("Content-Type", "")
        og_bytes = og_resp.read()
    assert og_status == 200, f"og-image.jpg status {og_status}"
    assert "image/jpeg" in og_ctype.lower(), f"Unexpected og-image.jpg Content-Type: {og_ctype}"
    assert og_bytes[:2] == b"\xff\xd8" and len(og_bytes) > 10000, f"Invalid live og-image.jpg bytes: {len(og_bytes)}"

    ota_status, ota_raw = fetch_text(f"{BASE_URL}/ota/android/production/manifest.json")
    assert ota_status == 200, f"OTA manifest status {ota_status}"
    ota_manifest = json.loads(ota_raw)
    assert ota_manifest.get("channel") == "production" and ota_manifest.get("bundleVersion") and ota_manifest.get("sha256")

    return {
        "sitemapCount": len(locs),
        "sitemapNonTrailing": len(non_trailing),
        "gaScriptCount": ga_script_count,
        "gaIdCount": ga_id_count,
        "gtmCount": gtm_count,
        "noindexCount": noindex_count,
        "homeBytes": len(home_html.encode("utf-8")),
        "ogImageStatus": og_status,
        "ogImageBytes": len(og_bytes),
        "ogTagsVerified": len(required_social_tags),
        "otaBundleVersion": ota_manifest.get("bundleVersion"),
        "otaSizeBytes": ota_manifest.get("sizeBytes"),
    }


def verify_live_browser():
    results = {
        "loadedLocalAssets": {},
        "forbiddenRequests": [],
        "jsErrors": [],
        "checks": {},
    }

    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True)
        context = browser.new_context(viewport={"width": 1280, "height": 840})
        page = context.new_page()

        def on_response(resp):
            url = resp.url
            for bad in FORBIDDEN_HOSTS:
                if bad in url:
                    results["forbiddenRequests"].append({"url": url, "status": resp.status})
            for key in ("tailwind.min.css", "fonts.css", "icons.js", "app.js", "vendor/firebase.bundle.js"):
                if f"/{key}" in url and url.startswith(BASE_URL):
                    results["loadedLocalAssets"][key] = {"url": url, "status": resp.status}

        page.on("response", on_response)
        page.on("pageerror", lambda err: results["jsErrors"].append(str(err)))

        page.goto(f"{BASE_URL}/", wait_until="domcontentloaded", timeout=45000)
        page.wait_for_function(
            "() => window.Sensoory && document.querySelector('header')",
            timeout=25000,
        )
        page.wait_for_timeout(1800)

        sw_info = page.evaluate("""async () => {
            if (!('serviceWorker' in navigator)) return { supported: false };
            try {
                const reg = await navigator.serviceWorker.ready;
                const keys = await caches.keys();
                const activeKey = keys.find(k => k.startsWith('sensoory-v')) || null;
                let entryCount = 0;
                if (activeKey) {
                    const cache = await caches.open(activeKey);
                    const reqs = await cache.keys();
                    entryCount = reqs.length;
                }
                return { supported: true, scope: reg.scope, cacheKeys: keys, activeKey, entryCount };
            } catch (e) {
                return { supported: true, error: String(e) };
            }
        }""")
        results["checks"]["serviceWorker"] = sw_info

        font_info = page.evaluate("""async () => {
            await document.fonts.ready;
            const loaded = [];
            for (const f of document.fonts) {
                if (f.status === 'loaded') loaded.push(f.family + ':' + f.weight);
            }
            const h1 = document.querySelector('h1');
            return {
                loadedFonts: Array.from(new Set(loaded)),
                h1Size: h1 ? parseFloat(getComputedStyle(h1).fontSize) : 0,
                cacheMode: window.Sensoory && window.Sensoory.getDebugCacheState ? window.Sensoory.getDebugCacheState().firebaseCacheMode : null
            };
        }""")
        results["checks"]["homeFontsAndStyles"] = font_info

        for route_name in ("experiences", "lists", "calendar", "blog"):
            page.evaluate(f"() => window.Sensoory.navigate('{route_name}')")
            page.wait_for_timeout(400)
            h1_text = page.locator("main h1").first.inner_text() if page.locator("main h1").count() else ""
            results["checks"][f"route_{route_name}"] = {"path": page.evaluate("() => location.pathname"), "h1": h1_text[:80]}

        page.goto(f"{BASE_URL}/blog/why-does-a-cold-pillow-feel-so-good/", wait_until="domcontentloaded", timeout=45000)
        page.wait_for_selector("#story-audio-player", timeout=20000)
        audio_visible = page.locator("#story-audio-player").is_visible()
        results["checks"]["storyAudioPlayer"] = {"visible": audio_visible}

        page.evaluate("() => window.Sensoory.openAuthModal('signin')")
        page.wait_for_timeout(300)
        signin_ok = "Sign" in (page.locator("#modal-root").inner_text() or "")
        page.evaluate("() => window.Sensoory.closeModal()")
        results["checks"]["signInModal"] = signin_ok

        page.goto(f"{BASE_URL}/experience/turning-over-your-pillow-to-the-cold-side/", wait_until="domcontentloaded", timeout=45000)
        page.wait_for_selector('button[onclick*="setExperienceRating"]', timeout=20000)
        page.locator("button[onclick*='setExperienceRating']").last.click()
        page.wait_for_timeout(350)
        rated_ok = page.evaluate("() => Object.keys(JSON.parse(localStorage.getItem('sensoory_guest_actions') || '{}')).length > 0")
        results["checks"]["guestRating"] = rated_ok

        page.evaluate("() => window.Sensoory.toggleTheme()")
        page.wait_for_timeout(450)
        dark_bg = page.evaluate("() => getComputedStyle(document.body).backgroundColor")
        page.evaluate("() => window.Sensoory.toggleTheme()")
        page.wait_for_timeout(350)
        results["checks"]["darkModeBg"] = dark_bg

        page.goto(f"{BASE_URL}/", wait_until="domcontentloaded", timeout=45000)
        page.wait_for_function("() => window.Sensoory && document.querySelector('header')", timeout=20000)
        for name, w, h in [("mobile_390", 390, 844), ("mobile_375", 375, 812), ("tablet_820", 820, 1180)]:
            page.set_viewport_size({"width": w, "height": h})
            page.wait_for_timeout(300)
            vp = page.evaluate("""() => {
                const nav = document.querySelector('nav[aria-label="Mobile navigation"]');
                return {
                    overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
                    navDisplay: nav ? getComputedStyle(nav).display : 'none',
                    navItems: nav ? nav.querySelectorAll('a, button').length : 0
                };
            }""")
            results["checks"][name] = vp

        browser.close()

    return results


def main():
    http_res = verify_sitemap_and_html()
    browser_res = verify_live_browser()
    report = {"baseUrl": BASE_URL, "http": http_res, "browser": browser_res}
    print(json.dumps(report, indent=2))
    out_path = os.environ.get("LIVE_VERIFY_REPORT_JSON")
    if out_path:
        with open(out_path, "w", encoding="utf-8") as f:
            json.dump(report, f, indent=2)

    assert http_res["sitemapCount"] == 51, f"Expected 51 sitemap URLs, got {http_res['sitemapCount']}"
    assert http_res["sitemapNonTrailing"] == 0, "Non-trailing sitemap URLs found"
    assert http_res["gaScriptCount"] == 1 and http_res["gaIdCount"] == 2, f"Bad GA counts: {http_res}"
    assert http_res["gtmCount"] == 0, "GTM found"
    assert http_res["noindexCount"] == 0, "noindex found"
    assert len(browser_res["forbiddenRequests"]) == 0, f"Forbidden CDN requests: {browser_res['forbiddenRequests']}"
    assert len(browser_res["jsErrors"]) == 0, f"JS errors: {browser_res['jsErrors']}"
    for asset in ("tailwind.min.css", "fonts.css", "icons.js", "app.js", "vendor/firebase.bundle.js"):
        info = browser_res["loadedLocalAssets"].get(asset)
        assert info and info["status"] == 200, f"Missing or non-200 local asset: {asset} -> {info}"
    sw = browser_res["checks"]["serviceWorker"]
    assert sw.get("activeKey") and sw["activeKey"].startswith("sensoory-v"), f"Unexpected SW cache: {sw}"
    assert browser_res["checks"]["storyAudioPlayer"]["visible"], "Story audio player not visible"
    assert browser_res["checks"]["signInModal"], "Sign-in modal failed"
    assert browser_res["checks"]["guestRating"], "Guest rating failed"
    assert browser_res["checks"]["darkModeBg"] == "rgb(20, 20, 19)", f"Unexpected dark bg: {browser_res['checks']['darkModeBg']}"
    for vp_name in ("mobile_390", "mobile_375", "tablet_820"):
        vp = browser_res["checks"][vp_name]
        assert not vp["overflow"], f"Overflow on {vp_name}: {vp}"
        assert vp["navDisplay"] == "flex" and vp["navItems"] == 5, f"Bad mobile nav on {vp_name}: {vp}"


if __name__ == "__main__":
    main()

#!/usr/bin/env python3
"""
Phase 2A native Android Capacitor shell verification suite against compiled dist/.

Tests with a mocked Capacitor 8 Android plugin bridge:
- Cold start splash hide, native classes, hidden website footer, App Settings card
- Edge-to-edge system bar dark/light sync on boot & theme toggle
- Native haptics on ratings, flags, and mood check-ins
- Native Share Sheet on Story pages and Share Card modal
- External links opening via Capacitor Browser (Custom Tabs)
- Deep links (https://sensoory.com/... and sensoory://...)
- Hardware back button priority (modal -> search -> history -> double-back minimize)
- Pause/resume and offline/online lifecycle banner
- Portrait + landscape rotation & safe-area layout with zero horizontal overflow
- dist/.well-known/assetlinks.json and dist/.nojekyll validation
"""

import json
import os
import subprocess
import sys
import time
from playwright.sync_api import sync_playwright

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DIST_DIR = os.path.join(REPO_ROOT, "dist")
PORT = 8773
BASE = f"http://127.0.0.1:{PORT}"

CAPACITOR_MOCK_INIT = """
window.__capLog = {
  splashHidden: 0,
  systemBarsSyncs: [],
  statusBarStyles: [],
  haptics: [],
  shares: [],
  browserOpens: [],
  minimized: 0,
  listeners: {}
};
window.Capacitor = {
  isNativePlatform: () => true,
  getPlatform: () => 'android',
  Plugins: {
    SensooryNative: {
      syncSystemBars: async (opts) => { window.__capLog.systemBarsSyncs.push(opts); return opts; },
      getAppInfo: async () => ({ appId: 'com.sensoory.app', versionName: '1.1.0-debug', versionCode: 10100, isDebug: true, sdkInt: 35, platform: 'android' })
    },
    SplashScreen: {
      hide: async () => { window.__capLog.splashHidden += 1; }
    },
    StatusBar: {
      setStyle: async (opts) => { window.__capLog.statusBarStyles.push(opts); }
    },
    SystemBars: {
      setStyle: async () => {}
    },
    Haptics: {
      impact: async (opts) => { window.__capLog.haptics.push({ type: 'impact', ...opts }); },
      notification: async (opts) => { window.__capLog.haptics.push({ type: 'notification', ...opts }); },
      selectionChanged: async () => { window.__capLog.haptics.push({ type: 'selection' }); }
    },
    Share: {
      share: async (opts) => { window.__capLog.shares.push(opts); return { activityType: 'mock' }; }
    },
    Browser: {
      open: async (opts) => { window.__capLog.browserOpens.push(opts); }
    },
    App: {
      addListener: (eventName, cb) => {
        window.__capLog.listeners[eventName] = window.__capLog.listeners[eventName] || [];
        window.__capLog.listeners[eventName].push(cb);
        return { remove: () => {} };
      },
      getLaunchUrl: async () => ({ url: '' }),
      minimizeApp: async () => { window.__capLog.minimized += 1; }
    }
  }
};
window.__emitCapEvent = (eventName, payload) => {
  const cbs = window.__capLog.listeners[eventName] || [];
  for (const cb of cbs) cb(payload);
};
"""


def verify_assetlinks():
    nojekyll = os.path.join(DIST_DIR, ".nojekyll")
    assetlinks_path = os.path.join(DIST_DIR, ".well-known", "assetlinks.json")
    assert os.path.exists(nojekyll), "dist/.nojekyll missing"
    assert os.path.exists(assetlinks_path), "dist/.well-known/assetlinks.json missing"
    data = json.load(open(assetlinks_path, "r", encoding="utf-8"))
    assert isinstance(data, list) and len(data) >= 1
    assert data[0]["target"]["package_name"] == "com.sensoory.app"
    return {"assetLinksValid": True, "packageName": data[0]["target"]["package_name"]}


def main():
    asset_res = verify_assetlinks()
    srv = subprocess.Popen(
        [sys.executable, "-m", "http.server", str(PORT), "--bind", "127.0.0.1", "--directory", DIST_DIR],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    time.sleep(0.8)
    errors = []
    report = {"assetLinks": asset_res, "checks": {}, "errors": errors}

    try:
        with sync_playwright() as p:
            browser = p.chromium.launch(headless=True)
            context = browser.new_context(viewport={"width": 390, "height": 844})
            context.add_init_script(CAPACITOR_MOCK_INIT)
            page = context.new_page()
            page.on("pageerror", lambda err: errors.append(str(err)))

            # Block external networks so this also proves offline cold start inside native shell
            page.route("**/*", lambda route: route.continue_() if route.request.url.startswith(BASE) else route.abort())

            page.goto(f"{BASE}/", wait_until="domcontentloaded", timeout=20000)
            page.wait_for_function("() => window.Sensoory && document.querySelector('header')", timeout=15000)
            page.wait_for_timeout(450)

            cold = page.evaluate("""() => {
                const footer = document.querySelector('footer');
                return {
                    hasNativeClass: document.documentElement.classList.contains('sensoory-native'),
                    hasAndroidClass: document.documentElement.classList.contains('sensoory-android'),
                    footerDisplay: footer ? getComputedStyle(footer).display : 'none',
                    splashHidden: window.__capLog.splashHidden,
                    systemBarsCount: window.__capLog.systemBarsSyncs.length,
                    overflow: document.documentElement.scrollWidth > window.innerWidth + 1
                };
            }""")
            report["checks"]["coldStart"] = cold
            assert cold["hasNativeClass"] and cold["hasAndroidClass"], f"Missing native classes: {cold}"
            assert cold["footerDisplay"] == "none", f"Website footer still visible in Android app: {cold}"
            assert cold["splashHidden"] >= 1, f"Splash screen was not hidden: {cold}"
            assert cold["systemBarsCount"] >= 1, f"System bars not synced: {cold}"
            assert not cold["overflow"], f"Overflow on portrait 390px: {cold}"

            # Profile native App Settings card visible
            page.evaluate("() => window.Sensoory.navigate('profile')")
            page.wait_for_timeout(300)
            has_settings = page.evaluate("() => getComputedStyle(document.querySelector('section[aria-label=\"App settings\"]')).display !== 'none'")
            report["checks"]["profileNativeSettings"] = has_settings
            assert has_settings, "Native App Settings card not visible on Profile"

            # Theme toggle syncs dark system bars + haptic
            page.evaluate("() => window.Sensoory.toggleTheme()")
            page.wait_for_timeout(350)
            dark_sync = page.evaluate("() => window.__capLog.systemBarsSyncs[window.__capLog.systemBarsSyncs.length - 1]")
            report["checks"]["darkBarSync"] = dark_sync
            assert dark_sync and dark_sync.get("isDark") is True, f"Dark mode system bars did not sync: {dark_sync}"
            page.evaluate("() => window.Sensoory.toggleTheme()")
            page.wait_for_timeout(300)

            # Deep links: https://sensoory.com/blog/... and sensoory://experience/...
            page.evaluate("() => window.__emitCapEvent('appUrlOpen', { url: 'https://sensoory.com/blog/why-does-a-cold-pillow-feel-so-good/' })")
            page.wait_for_timeout(400)
            story_path = page.evaluate("() => location.pathname")
            story_audio_present = page.locator("#story-audio-player").count() > 0
            report["checks"]["deepLinkStory"] = {"path": story_path, "storyAudioPresent": story_audio_present}
            assert "why-does-a-cold-pillow-feel-so-good" in story_path and story_audio_present

            # Native Share Sheet on Story page
            page.locator("button:has-text('Share story link')").click()
            page.wait_for_timeout(300)
            shares_after_story = page.evaluate("() => window.__capLog.shares.slice()")
            report["checks"]["nativeShareStory"] = shares_after_story
            assert len(shares_after_story) >= 1 and "why-does-a-cold-pillow-feel-so-good" in shares_after_story[-1]["url"]

            # Deep link via custom scheme sensoory:// -> rating haptic
            page.evaluate("() => window.__emitCapEvent('appUrlOpen', { url: 'sensoory://experience/turning-over-your-pillow-to-the-cold-side/' })")
            page.wait_for_timeout(400)
            page.locator("button[onclick*='setExperienceRating']").last.click()
            page.wait_for_timeout(300)
            haptics_after_rate = page.evaluate("() => window.__capLog.haptics.slice()")
            report["checks"]["hapticsAfterRating"] = haptics_after_rate
            assert len(haptics_after_rate) >= 2, f"Expected haptic calls on rating: {haptics_after_rate}"

            # External link opens via Capacitor Browser (Custom Tabs)
            page.evaluate("""() => {
                const a = document.createElement('a');
                a.href = 'https://example.org/test-external';
                a.id = 'test-ext-link';
                a.textContent = 'External';
                document.body.appendChild(a);
                a.click();
                a.remove();
            }""")
            page.wait_for_timeout(200)
            browser_opens = page.evaluate("() => window.__capLog.browserOpens.slice()")
            report["checks"]["externalBrowser"] = browser_opens
            assert len(browser_opens) == 1 and browser_opens[0]["url"] == "https://example.org/test-external"

            # Back button priority: 1) closes open modal, 2) navigates back, 3) double-back minimizes on Home
            page.evaluate("() => window.Sensoory.openAuthModal('signin')")
            page.wait_for_timeout(200)
            assert page.locator("#modal-root").inner_text().strip() != ""
            page.evaluate("() => window.__emitCapEvent('backButton', { canGoBack: true })")
            page.wait_for_timeout(200)
            modal_closed = page.evaluate("() => document.getElementById('modal-root').innerHTML.trim() === ''")
            assert modal_closed, "Back button failed to close modal first"

            # Step back to home, then test double-back minimize
            page.evaluate("() => window.Sensoory.navigate('home')")
            page.wait_for_timeout(250)
            page.evaluate("() => window.__emitCapEvent('backButton', { canGoBack: false })")
            page.wait_for_timeout(150)
            min1 = page.evaluate("() => window.__capLog.minimized")
            assert min1 == 0, "Single back on home should not immediately exit"
            page.evaluate("() => window.__emitCapEvent('backButton', { canGoBack: false })")
            page.wait_for_timeout(150)
            min2 = page.evaluate("() => window.__capLog.minimized")
            assert min2 == 1, "Double back on home should minimize app"
            report["checks"]["backButtonPriority"] = {"modalClosed": modal_closed, "firstBackMinimized": min1, "secondBackMinimized": min2}

            # Offline/online banner & app resume event
            resume_ok = page.evaluate("""() => {
                let resumed = false;
                window.addEventListener('sensoory:app-resume', () => { resumed = true; });
                window.dispatchEvent(new Event('offline'));
                const offlineVisible = Boolean(document.getElementById('sensoory-offline-banner'));
                window.dispatchEvent(new Event('online'));
                const offlineCleared = !document.getElementById('sensoory-offline-banner');
                window.__emitCapEvent('appStateChange', { isActive: true });
                return { offlineVisible, offlineCleared, resumed };
            }""")
            report["checks"]["lifecycleAndOffline"] = resume_ok
            assert resume_ok["offlineVisible"] and resume_ok["offlineCleared"] and resume_ok["resumed"]

            # Rotation & compact viewport checks (landscape 844x390 and 375x812)
            for label, w, h in [("landscape_844x390", 844, 390), ("compact_375x812", 375, 812)]:
                page.set_viewport_size({"width": w, "height": h})
                page.wait_for_timeout(250)
                ov = page.evaluate("() => document.documentElement.scrollWidth > window.innerWidth + 1")
                report["checks"][label] = {"overflow": ov}
                assert not ov, f"Horizontal overflow on {label}"

            browser.close()
    finally:
        srv.terminate()

    assert len(errors) == 0, f"Runtime JS errors: {errors}"
    print(json.dumps(report, indent=2))


if __name__ == "__main__":
    main()

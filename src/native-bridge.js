/**
 * Sensoory Native Android / Capacitor Bridge
 *
 * Zero-bloat bridge that talks directly to Capacitor 8 native plugins via
 * window.Capacitor.Plugins when running inside the Sensoory Android/iOS app,
 * and falls back gracefully to standard Web APIs on sensoory.com.
 */

export function getCapacitor() {
  return typeof window !== 'undefined' && window.Capacitor ? window.Capacitor : null;
}

export function isNativeApp() {
  try {
    const cap = getCapacitor();
    return Boolean(cap && typeof cap.isNativePlatform === 'function' && cap.isNativePlatform());
  } catch (e) {
    return false;
  }
}

export function getNativePlatform() {
  try {
    const cap = getCapacitor();
    if (cap && typeof cap.getPlatform === 'function') return cap.getPlatform();
  } catch (e) {}
  return 'web';
}

export function isAndroidNative() {
  return isNativeApp() && getNativePlatform() === 'android';
}

function getPlugins() {
  const cap = getCapacitor();
  return (cap && cap.Plugins) ? cap.Plugins : {};
}

export function applyNativeDocumentClasses() {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  let forcePreview = false;
  try {
    const params = new URLSearchParams(window.location.search || '');
    if (params.get('nativePreview') === '1') forcePreview = true;
    if (localStorage.getItem('sensoory_native_preview') === '1') forcePreview = true;
  } catch (e) {}

  if (isNativeApp() || forcePreview) {
    root.classList.add('sensoory-native');
    const plat = isNativeApp() ? getNativePlatform() : 'android';
    if (plat === 'android') root.classList.add('sensoory-android');
    if (plat === 'ios') root.classList.add('sensoory-ios');
  }
}

let splashHidden = false;
export async function hideNativeSplash() {
  if (splashHidden || !isNativeApp()) return;
  splashHidden = true;
  try {
    const { SplashScreen } = getPlugins();
    if (SplashScreen && typeof SplashScreen.hide === 'function') {
      await SplashScreen.hide({ fadeOutDuration: 220 });
    }
  } catch (e) {}
}

export async function syncNativeSystemBars(isDark) {
  if (!isNativeApp()) return;
  const plugins = getPlugins();
  const darkBool = Boolean(isDark);
  try {
    if (plugins.SensooryNative && typeof plugins.SensooryNative.syncSystemBars === 'function') {
      await plugins.SensooryNative.syncSystemBars({ isDark: darkBool });
    }
  } catch (e) {}
  try {
    if (plugins.StatusBar && typeof plugins.StatusBar.setStyle === 'function') {
      // Capacitor StatusBar: DARK = light icons for dark bg, LIGHT = dark icons for light bg
      await plugins.StatusBar.setStyle({ style: darkBool ? 'DARK' : 'LIGHT' });
    }
  } catch (e) {}
  try {
    if (plugins.SystemBars && typeof plugins.SystemBars.setStyle === 'function') {
      await plugins.SystemBars.setStyle({ style: darkBool ? 'DARK' : 'LIGHT' });
    }
  } catch (e) {}
}

export function areHapticsEnabled() {
  try {
    if (localStorage.getItem('sensoory_haptics') === 'off') return false;
    if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      return false;
    }
  } catch (e) {}
  return true;
}

export async function triggerHaptic(kind = 'light') {
  if (!areHapticsEnabled()) return;
  const { Haptics } = getPlugins();
  if (isNativeApp() && Haptics) {
    try {
      if (kind === 'success' && typeof Haptics.notification === 'function') {
        await Haptics.notification({ type: 'SUCCESS' });
        return;
      }
      if (kind === 'warning' && typeof Haptics.notification === 'function') {
        await Haptics.notification({ type: 'WARNING' });
        return;
      }
      if (kind === 'selection' && typeof Haptics.selectionChanged === 'function') {
        await Haptics.selectionChanged();
        return;
      }
      if (typeof Haptics.impact === 'function') {
        const style = kind === 'medium' ? 'MEDIUM' : kind === 'heavy' ? 'HEAVY' : 'LIGHT';
        await Haptics.impact({ style });
        return;
      }
    } catch (e) {}
  }
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      const ms = kind === 'success' ? [12, 30, 18] : kind === 'medium' ? 16 : 8;
      navigator.vibrate(ms);
    }
  } catch (e) {}
}

export async function shareContent({ title = 'Sensoory', text = '', url = '' }) {
  const cleanUrl = url || 'https://sensoory.com/';
  const { Share } = getPlugins();
  if (isNativeApp() && Share && typeof Share.share === 'function') {
    try {
      await Share.share({
        title,
        text: text || title,
        url: cleanUrl,
        dialogTitle: 'Share from Sensoory'
      });
      await triggerHaptic('light');
      return { shared: true, method: 'capacitor-share' };
    } catch (err) {
      const msg = String(err?.message || err || '').toLowerCase();
      if (msg.includes('cancel')) {
        return { shared: false, cancelled: true, method: 'capacitor-share' };
      }
    }
  }
  if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
    try {
      await navigator.share({ title, text: text || title, url: cleanUrl });
      return { shared: true, method: 'web-share' };
    } catch (err) {
      if (err && err.name === 'AbortError') {
        return { shared: false, cancelled: true, method: 'web-share' };
      }
    }
  }
  return { shared: false, cancelled: false, method: 'none' };
}

export async function openExternalUrl(url, isDark = false) {
  if (!url) return false;
  const { Browser } = getPlugins();
  if (isNativeApp() && Browser && typeof Browser.open === 'function') {
    try {
      await Browser.open({
        url,
        toolbarColor: isDark ? '#141413' : '#FAF9F5',
        presentationStyle: 'popover'
      });
      return true;
    } catch (e) {}
  }
  try {
    window.open(url, '_blank', 'noopener,noreferrer');
    return true;
  } catch (e) {
    return false;
  }
}

export function parseSensooryDeepLink(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return null;
  try {
    const trimmed = rawUrl.trim();
    if (trimmed.startsWith('sensoory://')) {
      const rest = trimmed.slice('sensoory://'.length).replace(/^\/+/, '');
      return '/' + rest;
    }
    const parsed = new URL(trimmed);
    const host = parsed.hostname.toLowerCase();
    if (host === 'sensoory.com' || host === 'www.sensoory.com') {
      const path = parsed.pathname || '/';
      const search = parsed.search || '';
      const hash = parsed.hash || '';
      return `${path}${search}${hash}`;
    }
  } catch (e) {}
  return null;
}

export async function getNativeAppInfo() {
  const plugins = getPlugins();
  if (isNativeApp()) {
    try {
      if (plugins.SensooryNative && typeof plugins.SensooryNative.getAppInfo === 'function') {
        return await plugins.SensooryNative.getAppInfo();
      }
    } catch (e) {}
    try {
      if (plugins.App && typeof plugins.App.getInfo === 'function') {
        const info = await plugins.App.getInfo();
        return {
          appId: info.id || 'com.sensoory.app',
          versionName: info.version || '1.1.0',
          versionCode: Number(info.build || 10100),
          isDebug: false,
          platform: getNativePlatform()
        };
      }
    } catch (e) {}
  }
  return {
    appId: 'com.sensoory.app',
    versionName: '1.1.0',
    versionCode: 10100,
    isDebug: false,
    platform: 'web'
  };
}

let lifecycleInitialized = false;
let lastBackPressAt = 0;

export function initNativeShellLifecycle(handlers = {}) {
  applyNativeDocumentClasses();
  if (lifecycleInitialized) return;
  lifecycleInitialized = true;

  const isDark = () => document.documentElement.classList.contains('dark');
  syncNativeSystemBars(isDark());

  // Safety timeout so native splash screen can never remain stuck
  if (isNativeApp()) {
    setTimeout(() => { hideNativeSplash(); }, 2500);
  }

  // Intercept external links inside native Android app so they open cleanly in Custom Tabs
  document.addEventListener('click', (event) => {
    if (!isNativeApp()) return;
    const anchor = event.target && event.target.closest ? event.target.closest('a[href]') : null;
    if (!anchor) return;
    const href = anchor.getAttribute('href') || '';
    if (!href || href.startsWith('#') || href.startsWith('/') || href.startsWith('mailto:') || href.startsWith('tel:')) {
      return;
    }
    try {
      const urlObj = new URL(href, window.location.origin);
      const host = urlObj.hostname.toLowerCase();
      const isInternal =
        urlObj.origin === window.location.origin ||
        host === 'sensoory.com' ||
        host === 'www.sensoory.com';
      if (!isInternal && (urlObj.protocol === 'https:' || urlObj.protocol === 'http:')) {
        event.preventDefault();
        openExternalUrl(urlObj.href, isDark());
      } else if ((host === 'sensoory.com' || host === 'www.sensoory.com') && typeof handlers.onDeepLink === 'function') {
        const internalTarget = parseSensooryDeepLink(urlObj.href);
        if (internalTarget) {
          event.preventDefault();
          handlers.onDeepLink(internalTarget);
        }
      }
    } catch (e) {}
  });

  // Online / Offline listeners for both web and native
  window.addEventListener('online', () => {
    if (typeof handlers.onConnectivityChange === 'function') {
      handlers.onConnectivityChange(true);
    }
  });
  window.addEventListener('offline', () => {
    if (typeof handlers.onConnectivityChange === 'function') {
      handlers.onConnectivityChange(false);
    }
  });

  if (!isNativeApp()) return;
  const { App } = getPlugins();
  if (!App || typeof App.addListener !== 'function') return;

  // 1. Hardware back button & predictive-back handling
  try {
    App.addListener('backButton', ({ canGoBack }) => {
      if (typeof handlers.hasOpenModal === 'function' && handlers.hasOpenModal()) {
        if (typeof handlers.closeModal === 'function') handlers.closeModal();
        triggerHaptic('selection');
        return;
      }
      if (typeof handlers.hasOpenSearch === 'function' && handlers.hasOpenSearch()) {
        if (typeof handlers.closeSearch === 'function') handlers.closeSearch();
        return;
      }
      const route = typeof handlers.getCurrentRoute === 'function' ? handlers.getCurrentRoute() : 'home';
      if (route !== 'home') {
        if (canGoBack && window.history.length > 1) {
          window.history.back();
        } else if (typeof handlers.goHome === 'function') {
          handlers.goHome();
        }
        return;
      }
      // On home screen: double-back within 2s minimizes app cleanly
      const now = Date.now();
      if (now - lastBackPressAt < 2000) {
        lastBackPressAt = 0;
        if (typeof App.minimizeApp === 'function') {
          App.minimizeApp();
        } else if (typeof App.exitApp === 'function') {
          App.exitApp();
        }
      } else {
        lastBackPressAt = now;
        if (typeof handlers.showToast === 'function') {
          handlers.showToast('Press back again to exit Sensoory');
        }
      }
    });
  } catch (e) {}

  // 2. Deep links (warm start via appUrlOpen + cold start via getLaunchUrl)
  const dispatchDeepLink = (rawUrl) => {
    const internalTarget = parseSensooryDeepLink(rawUrl);
    if (internalTarget && typeof handlers.onDeepLink === 'function') {
      handlers.onDeepLink(internalTarget);
    }
  };
  try {
    App.addListener('appUrlOpen', (event) => {
      if (event && event.url) dispatchDeepLink(event.url);
    });
  } catch (e) {}
  try {
    if (typeof App.getLaunchUrl === 'function') {
      App.getLaunchUrl().then((res) => {
        if (res && res.url) dispatchDeepLink(res.url);
      }).catch(() => {});
    }
  } catch (e) {}

  // 3. Foreground / Background lifecycle
  try {
    App.addListener('appStateChange', ({ isActive }) => {
      if (isActive) {
        syncNativeSystemBars(isDark());
        if (typeof handlers.onResume === 'function') handlers.onResume();
      } else {
        if (typeof handlers.onPause === 'function') handlers.onPause();
      }
    });
  } catch (e) {}
}

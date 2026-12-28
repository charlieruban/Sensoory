/**
 * Sensoory Client-Side OTA Update Coordinator (Phase 3)
 *
 * Talks to the native SensooryOta Capacitor plugin:
 * - Confirms healthy startup via notifyAppReady() so automatic rollback watchdog clears
 * - Checks for updates quietly on launch (3s after paint) and foreground resume
 *   with strict 30-minute rate limiting
 * - Supports production and internal channels
 * - Never interrupts the active session; stages updates for next cold launch
 * - Emits privacy-safe GA4 events (bundle version & status only, zero PII)
 */

import { isNativeApp, getCapacitor } from './native-bridge.js';

const OTA_BASE_URL = 'https://sensoory.com/ota/android';
const RATE_LIMIT_MS = 30 * 60 * 1000;
const LAST_CHECK_KEY = 'sensoory_ota_last_check_ms';
const CHANNEL_KEY = 'sensoory_ota_channel';

let otaInitialized = false;
let otaCheckInFlight = false;
let cachedOtaState = {
  activeVersion: 'builtin',
  pendingVersion: '',
  previousVersion: '',
  channel: 'production',
  lastStatus: 'idle',
  lastRollbackReason: '',
  bundleMeta: null
};

function getOtaPlugin() {
  const cap = getCapacitor();
  return cap && cap.Plugins && cap.Plugins.SensooryOta ? cap.Plugins.SensooryOta : null;
}

function trackOtaEvent(eventName, params = {}) {
  try {
    if (typeof window !== 'undefined' && typeof window.gtag === 'function') {
      window.gtag('event', eventName, params);
    }
  } catch (e) {}
}

export function getOtaChannel() {
  try {
    const saved = localStorage.getItem(CHANNEL_KEY);
    if (saved === 'internal' || saved === 'production') return saved;
  } catch (e) {}
  return cachedOtaState.channel || 'production';
}

export function getManifestUrlForChannel(channel = getOtaChannel()) {
  const safeChannel = channel === 'internal' ? 'internal' : 'production';
  return `${OTA_BASE_URL}/${safeChannel}/manifest.json`;
}

export async function loadCurrentBundleMeta() {
  try {
    const res = await fetch('/ota-meta.json', { cache: 'no-store' });
    if (res.ok) {
      cachedOtaState.bundleMeta = await res.json();
      return cachedOtaState.bundleMeta;
    }
  } catch (e) {}
  return cachedOtaState.bundleMeta;
}

export async function refreshOtaState() {
  await loadCurrentBundleMeta();
  const plugin = getOtaPlugin();
  if (!isNativeApp() || !plugin || typeof plugin.getState !== 'function') {
    return { ...cachedOtaState };
  }
  try {
    const st = await plugin.getState();
    cachedOtaState = {
      ...cachedOtaState,
      activeVersion: st.activeVersion || 'builtin',
      pendingVersion: st.pendingVersion || '',
      previousVersion: st.previousVersion || '',
      channel: st.channel || getOtaChannel(),
      lastRollbackReason: st.lastRollbackReason || '',
      nativeVersionName: st.nativeVersionName || '1.1.0',
      nativeVersionCode: st.nativeVersionCode || 10100,
      isUsingBuiltin: Boolean(st.isUsingBuiltin)
    };
  } catch (e) {}
  return { ...cachedOtaState };
}

export function getCachedOtaState() {
  return { ...cachedOtaState };
}

export async function confirmOtaAppReady() {
  const plugin = getOtaPlugin();
  if (!isNativeApp() || !plugin || typeof plugin.notifyAppReady !== 'function') {
    return { confirmed: false, reason: 'web' };
  }
  try {
    const res = await plugin.notifyAppReady();
    if (res && res.newlyConfirmed && res.activeVersion) {
      trackOtaEvent('ota_update_applied', {
        bundle_version: String(res.activeVersion),
        channel: getOtaChannel()
      });
    }
    if (res && res.lastRollbackReason) {
      trackOtaEvent('ota_rollback', {
        reason: String(res.lastRollbackReason),
        channel: getOtaChannel()
      });
    }
    await refreshOtaState();
    return res || { confirmed: true };
  } catch (e) {
    return { confirmed: false, error: String(e) };
  }
}

export async function setOtaChannel(channel) {
  const next = channel === 'internal' ? 'internal' : 'production';
  try { localStorage.setItem(CHANNEL_KEY, next); } catch (e) {}
  cachedOtaState.channel = next;
  const plugin = getOtaPlugin();
  if (isNativeApp() && plugin && typeof plugin.setChannel === 'function') {
    try { await plugin.setChannel({ channel: next }); } catch (e) {}
  }
  return next;
}

export async function checkForOtaUpdate({ force = false, manifestUrlOverride = null } = {}) {
  const plugin = getOtaPlugin();
  if (!isNativeApp() || !plugin || typeof plugin.checkAndStageUpdate !== 'function') {
    return { status: 'not_native' };
  }
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    cachedOtaState.lastStatus = 'offline';
    return { status: 'offline' };
  }
  if (otaCheckInFlight) {
    return { status: 'in_flight' };
  }

  const now = Date.now();
  if (!force) {
    try {
      const last = Number(localStorage.getItem(LAST_CHECK_KEY) || '0');
      if (last > 0 && now - last < RATE_LIMIT_MS) {
        cachedOtaState.lastStatus = 'rate_limited';
        return { status: 'rate_limited', nextCheckInMs: RATE_LIMIT_MS - (now - last) };
      }
    } catch (e) {}
  }

  otaCheckInFlight = true;
  try {
    const manifestUrl = manifestUrlOverride || getManifestUrlForChannel();
    const res = await plugin.checkAndStageUpdate({ manifestUrl, force: Boolean(force) });
    try { localStorage.setItem(LAST_CHECK_KEY, String(Date.now())); } catch (e) {}
    cachedOtaState.lastStatus = res?.status || 'checked';
    if (res && res.status === 'staged') {
      trackOtaEvent('ota_update_staged', {
        bundle_version: String(res.bundleVersion || ''),
        channel: getOtaChannel()
      });
    } else if (res && res.status === 'rejected') {
      trackOtaEvent('ota_update_rejected', {
        reason: String(res.reason || 'integrity_failed'),
        channel: getOtaChannel()
      });
    }
    await refreshOtaState();
    return res || { status: 'up_to_date' };
  } catch (err) {
    cachedOtaState.lastStatus = 'error';
    return { status: 'error', reason: String(err?.message || err) };
  } finally {
    otaCheckInFlight = false;
  }
}

export function initOtaLifecycle({ onStateChange } = {}) {
  if (otaInitialized) return;
  otaInitialized = true;

  const notifyUi = () => {
    if (typeof onStateChange === 'function') {
      try { onStateChange(getCachedOtaState()); } catch (e) {}
    }
  };

  confirmOtaAppReady().then(notifyUi).catch(() => {});

  if (!isNativeApp()) return;

  // Quiet background check 3s after cold launch
  setTimeout(() => {
    checkForOtaUpdate({ force: false }).then(notifyUi).catch(() => {});
  }, 3000);

  // Quiet rate-limited check when returning to foreground
  window.addEventListener('sensoory:app-resume', () => {
    checkForOtaUpdate({ force: false }).then(notifyUi).catch(() => {});
  });
}

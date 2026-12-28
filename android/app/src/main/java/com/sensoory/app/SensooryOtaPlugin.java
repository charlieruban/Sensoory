package com.sensoory.app;

import android.content.Context;
import android.os.Handler;
import android.os.Looper;
import com.getcapacitor.Bridge;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.BufferedInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONObject;

/**
 * Capacitor 8 plugin bridging SensooryOtaCore to the WebView.
 * Runs network manifest checks and ZIP downloads quietly on a background thread,
 * verifies SHA-256 + ECDSA P-256 integrity, stages bundles for the next launch,
 * and arms a 10-second startup health watchdog with automatic rollback.
 */
@CapacitorPlugin(name = "SensooryOta")
public class SensooryOtaPlugin extends Plugin {

    private static final long HEALTH_WATCHDOG_MS = 10_000L;
    private static final ExecutorService IO_EXECUTOR = Executors.newSingleThreadExecutor();
    private static final Handler MAIN_HANDLER = new Handler(Looper.getMainLooper());
    private static Runnable activeWatchdog = null;

    public static SensooryOtaCore getCore(Context context) {
        return new SensooryOtaCore(new File(context.getFilesDir(), "sensoory_ota"));
    }

    public static void applyBootBundle(MainActivity activity, Bridge bridge) {
        if (activity == null || bridge == null) return;
        SensooryOtaCore core = getCore(activity.getApplicationContext());
        File bootDir = core.resolveBootBundleDir();
        if (bootDir != null && bootDir.isDirectory()) {
            bridge.setServerBasePath(bootDir.getAbsolutePath());
        }

        SensooryOtaCore.OtaState st = core.loadState();
        cancelWatchdog();
        if (st.pendingHealthCheck && !st.activeVersion.isEmpty()) {
            activeWatchdog = () -> {
                SensooryOtaCore.OtaState latest = core.loadState();
                if (latest.pendingHealthCheck && !latest.activeVersion.isEmpty()) {
                    File fallback = core.rollbackNow("startup_watchdog_timeout_10s");
                    if (fallback != null && fallback.isDirectory()) {
                        bridge.setServerBasePath(fallback.getAbsolutePath());
                    } else {
                        bridge.setServerAssetPath("public");
                    }
                    if (bridge.getWebView() != null) {
                        bridge.getWebView().reload();
                    }
                }
            };
            MAIN_HANDLER.postDelayed(activeWatchdog, HEALTH_WATCHDOG_MS);
        }
    }

    private static void cancelWatchdog() {
        if (activeWatchdog != null) {
            MAIN_HANDLER.removeCallbacks(activeWatchdog);
            activeWatchdog = null;
        }
    }

    @PluginMethod
    public void getState(PluginCall call) {
        SensooryOtaCore core = getCore(getContext());
        SensooryOtaCore.OtaState st = core.loadState();
        JSObject ret = new JSObject();
        ret.put("activeVersion", st.activeVersion.isEmpty() ? "builtin" : st.activeVersion);
        ret.put("pendingVersion", st.pendingVersion);
        ret.put("previousVersion", st.previousVersion);
        ret.put("channel", st.channel);
        ret.put("pendingHealthCheck", st.pendingHealthCheck);
        ret.put("lastCheckedAt", st.lastCheckedAt);
        ret.put("lastRollbackReason", st.lastRollbackReason);
        ret.put("isUsingBuiltin", st.activeVersion.isEmpty());
        ret.put("nativeVersionName", BuildConfig.VERSION_NAME);
        ret.put("nativeVersionCode", BuildConfig.VERSION_CODE);
        call.resolve(ret);
    }

    @PluginMethod
    public void setChannel(PluginCall call) {
        String raw = call.getString("channel", "production");
        String channel = "internal".equalsIgnoreCase(raw) ? "internal" : "production";
        SensooryOtaCore core = getCore(getContext());
        SensooryOtaCore.OtaState st = core.loadState();
        st.channel = channel;
        try {
            core.saveState(st);
        } catch (Exception ignored) {
        }
        JSObject ret = new JSObject();
        ret.put("channel", channel);
        call.resolve(ret);
    }

    @PluginMethod
    public void notifyAppReady(PluginCall call) {
        cancelWatchdog();
        SensooryOtaCore core = getCore(getContext());
        boolean newlyConfirmed = core.confirmAppReady();
        SensooryOtaCore.OtaState st = core.loadState();
        JSObject ret = new JSObject();
        ret.put("confirmed", true);
        ret.put("newlyConfirmed", newlyConfirmed);
        ret.put("activeVersion", st.activeVersion.isEmpty() ? "builtin" : st.activeVersion);
        ret.put("lastRollbackReason", st.lastRollbackReason);
        call.resolve(ret);
    }

    @PluginMethod
    public void rollback(PluginCall call) {
        cancelWatchdog();
        SensooryOtaCore core = getCore(getContext());
        File fallback = core.rollbackNow(call.getString("reason", "manual_rollback"));
        Bridge bridge = getBridge();
        if (bridge != null && getActivity() != null) {
            getActivity().runOnUiThread(() -> {
                if (fallback != null && fallback.isDirectory()) {
                    bridge.setServerBasePath(fallback.getAbsolutePath());
                } else {
                    bridge.setServerAssetPath("public");
                }
                if (bridge.getWebView() != null) {
                    bridge.getWebView().reload();
                }
            });
        }
        JSObject ret = new JSObject();
        ret.put("rolledBack", true);
        call.resolve(ret);
    }

    @PluginMethod
    public void checkAndStageUpdate(PluginCall call) {
        final String manifestUrl = call.getString("manifestUrl", "https://sensoory.com/ota/android/production/manifest.json");
        final Context appCtx = getContext().getApplicationContext();

        IO_EXECUTOR.execute(() -> {
            File tmpZip = null;
            try {
                SensooryOtaCore core = getCore(appCtx);
                String manifestJson = downloadText(manifestUrl);
                JSONObject json = new JSONObject(manifestJson);

                SensooryOtaCore.Manifest m = new SensooryOtaCore.Manifest();
                m.schemaVersion = json.optInt("schemaVersion", 1);
                m.channel = json.optString("channel", "production");
                m.bundleVersion = json.optString("bundleVersion", "");
                m.commitSha = json.optString("commitSha", "");
                m.minNativeVersion = json.optString("minNativeVersion", "1.1.0");
                m.maxNativeVersion = json.optString("maxNativeVersion", "1.99.99");
                m.minNativeVersionCode = json.optInt("minNativeVersionCode", 10100);
                m.maxNativeVersionCode = json.optInt("maxNativeVersionCode", 19999);
                m.url = json.optString("url", "");
                m.sizeBytes = json.optLong("sizeBytes", 0L);
                m.sha256 = json.optString("sha256", "");
                m.signatureAlgorithm = json.optString("signatureAlgorithm", "SHA256withECDSA");
                m.signature = json.optString("signature", "");
                m.releaseNotes = json.optString("releaseNotes", "");

                if (!SensooryOtaCore.isNativeVersionCompatible(BuildConfig.VERSION_CODE, BuildConfig.VERSION_NAME, m)) {
                    JSObject ret = new JSObject();
                    ret.put("status", "incompatible");
                    ret.put("bundleVersion", m.bundleVersion);
                    ret.put("reason", "native_version_out_of_range");
                    call.resolve(ret);
                    return;
                }

                SensooryOtaCore.OtaState st = core.loadState();
                if (m.bundleVersion.equals(st.activeVersion) || m.bundleVersion.equals(st.pendingVersion)) {
                    st.lastCheckedAt = System.currentTimeMillis();
                    core.saveState(st);
                    JSObject ret = new JSObject();
                    ret.put("status", "up_to_date");
                    ret.put("bundleVersion", m.bundleVersion);
                    call.resolve(ret);
                    return;
                }

                if (st.blacklistedVersions.contains(m.bundleVersion)) {
                    JSObject ret = new JSObject();
                    ret.put("status", "rejected");
                    ret.put("bundleVersion", m.bundleVersion);
                    ret.put("reason", "version_blacklisted");
                    call.resolve(ret);
                    return;
                }

                if (m.url == null || !m.url.startsWith("https://")) {
                    JSObject ret = new JSObject();
                    ret.put("status", "rejected");
                    ret.put("bundleVersion", m.bundleVersion);
                    ret.put("reason", "insecure_bundle_url");
                    call.resolve(ret);
                    return;
                }

                tmpZip = File.createTempFile("sensoory-ota-", ".zip", appCtx.getCacheDir());
                downloadFile(m.url, tmpZip);

                SensooryOtaCore.StageResult stageRes = core.verifyAndStageZip(
                    m,
                    tmpZip,
                    BuildConfig.VERSION_CODE,
                    BuildConfig.VERSION_NAME,
                    BuildConfig.OTA_PUBLIC_KEY_PEM
                );

                JSObject ret = new JSObject();
                ret.put("status", stageRes.status);
                ret.put("reason", stageRes.reason);
                ret.put("bundleVersion", stageRes.bundleVersion);
                ret.put("releaseNotes", m.releaseNotes);
                call.resolve(ret);
            } catch (Exception e) {
                JSObject ret = new JSObject();
                ret.put("status", "error");
                ret.put("reason", e.getMessage() == null ? "network_error" : e.getMessage());
                call.resolve(ret);
            } finally {
                if (tmpZip != null && tmpZip.exists()) {
                    //noinspection ResultOfMethodCallIgnored
                    tmpZip.delete();
                }
            }
        });
    }

    private static String downloadText(String urlStr) throws Exception {
        HttpURLConnection conn = (HttpURLConnection) new URL(urlStr).openConnection();
        conn.setConnectTimeout(10_000);
        conn.setReadTimeout(15_000);
        conn.setRequestProperty("Cache-Control", "no-cache");
        int code = conn.getResponseCode();
        if (code != 200) throw new IllegalStateException("HTTP " + code);
        try (InputStream is = new BufferedInputStream(conn.getInputStream());
             ByteArrayOutputStream baos = new ByteArrayOutputStream()) {
            byte[] buf = new byte[4096];
            int n;
            while ((n = is.read(buf)) > 0) baos.write(buf, 0, n);
            return new String(baos.toByteArray(), StandardCharsets.UTF_8);
        } finally {
            conn.disconnect();
        }
    }

    private static void downloadFile(String urlStr, File dest) throws Exception {
        HttpURLConnection conn = (HttpURLConnection) new URL(urlStr).openConnection();
        conn.setConnectTimeout(12_000);
        conn.setReadTimeout(30_000);
        int code = conn.getResponseCode();
        if (code != 200) throw new IllegalStateException("HTTP " + code);
        try (InputStream is = new BufferedInputStream(conn.getInputStream());
             FileOutputStream fos = new FileOutputStream(dest)) {
            byte[] buf = new byte[8192];
            int n;
            while ((n = is.read(buf)) > 0) fos.write(buf, 0, n);
        } finally {
            conn.disconnect();
        }
    }
}

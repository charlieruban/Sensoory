package com.sensoory.app;

import android.app.Activity;
import android.os.Build;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = "SensooryNative")
public class SensooryNativePlugin extends Plugin {

    @PluginMethod
    public void syncSystemBars(PluginCall call) {
        boolean isDark = Boolean.TRUE.equals(call.getBoolean("isDark", false));
        Activity activity = getActivity();
        if (activity instanceof MainActivity) {
            activity.runOnUiThread(() -> {
                ((MainActivity) activity).applyBarStyle(isDark);
                JSObject ret = new JSObject();
                ret.put("isDark", isDark);
                call.resolve(ret);
            });
            return;
        }
        JSObject ret = new JSObject();
        ret.put("isDark", isDark);
        call.resolve(ret);
    }

    @PluginMethod
    public void getAppInfo(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("appId", BuildConfig.APPLICATION_ID);
        ret.put("versionName", BuildConfig.VERSION_NAME);
        ret.put("versionCode", BuildConfig.VERSION_CODE);
        ret.put("isDebug", BuildConfig.DEBUG);
        ret.put("sdkInt", Build.VERSION.SDK_INT);
        ret.put("platform", "android");
        call.resolve(ret);
    }
}

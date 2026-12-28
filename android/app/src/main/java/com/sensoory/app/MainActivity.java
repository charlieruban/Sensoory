package com.sensoory.app;

import android.content.res.Configuration;
import android.graphics.Color;
import android.os.Bundle;
import android.view.View;
import android.view.Window;
import android.webkit.WebView;
import androidx.core.splashscreen.SplashScreen;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    public void onCreate(Bundle savedInstanceState) {
        SplashScreen.installSplashScreen(this);
        registerPlugin(SensooryNativePlugin.class);
        registerPlugin(SensooryOtaPlugin.class);
        super.onCreate(savedInstanceState);

        SensooryOtaPlugin.applyBootBundle(this, getBridge());

        Window window = getWindow();
        WindowCompat.setDecorFitsSystemWindows(window, false);

        boolean systemDark = (getResources().getConfiguration().uiMode
            & Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES;
        applyBarStyle(systemDark);

        WebView.setWebContentsDebuggingEnabled(BuildConfig.DEBUG);
    }

    public void applyBarStyle(boolean isDark) {
        Window window = getWindow();
        if (window == null) return;
        int bgColor = Color.parseColor(isDark ? "#141413" : "#FAF9F5");
        View decorView = window.getDecorView();
        decorView.setBackgroundColor(bgColor);
        window.setStatusBarColor(Color.TRANSPARENT);
        window.setNavigationBarColor(Color.TRANSPARENT);

        WindowInsetsControllerCompat controller = WindowCompat.getInsetsController(window, decorView);
        if (controller != null) {
            controller.setAppearanceLightStatusBars(!isDark);
            controller.setAppearanceLightNavigationBars(!isDark);
        }

        if (getBridge() != null && getBridge().getWebView() != null) {
            getBridge().getWebView().setBackgroundColor(bgColor);
        }
    }
}

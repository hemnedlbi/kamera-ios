package com.chra4.camera;

import android.Manifest;
import android.content.Context;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.Bundle;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;

import androidx.appcompat.app.AlertDialog;
import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;

import com.getcapacitor.BridgeActivity;
import com.getcapacitor.WebViewListener;

import java.lang.ref.WeakReference;
import java.util.Collections;

/*
 کامێرا — Android shell for camera.4chra.com
 Design & Development Hemn A.Muhammad

 The page draws the map and beeps while it is on screen. KameraGuard (native) takes
 over the alerts while the app is in the background or the screen is off, exactly like
 KameraGuard.swift does on iPhone. A small script injected into the page reports
 Start / Stop and the settings to KameraGuard and keeps the page quiet in the background,
 so an alert never sounds twice.
*/
public class MainActivity extends BridgeActivity {

    private boolean hookAdded = false;

    @Override
    public void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        installHook();
    }

    private void installHook() {
        if (hookAdded || bridge == null) return;
        WebView wv = bridge.getWebView();
        if (wv == null) return;
        hookAdded = true;
        KameraGuard.get(this);
        wv.addJavascriptInterface(new KameraJs(this), "KameraAndroid");
        if (WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) {
            try {
                WebViewCompat.addDocumentStartJavaScript(wv, KameraGuard.HOOK_JS, new java.util.HashSet<>(java.util.Arrays.asList("https://localhost", "https://camera.4chra.com")));
            } catch (Exception ignored) {
                // the page-loaded listener below still installs it
            }
        }
        bridge.addWebViewListener(new WebViewListener() {
            @Override
            public void onPageLoaded(WebView view) {
                view.evaluateJavascript(KameraGuard.HOOK_JS, null); // does nothing if already installed
                view.evaluateJavascript(pausedJs(!KameraGuard.get(view.getContext()).isVisible()), null);
                String ui = uiJs(view.getContext());
                if (ui != null) view.evaluateJavascript(ui, null);   // extra settings (alert voice, about)
                String mapJs = asset(view.getContext(), "public/kg-map.js");
                if (mapJs != null) view.evaluateJavascript(mapJs, null);   // two-finger turning, open on my location
            }
        });
    }

    @Override
    public void onResume() {
        super.onResume();
        installHook();
        KameraGuard.get(this).setVisible(true);
        KameraGuard.get(this).permissionMaybeChanged();
        tellPage(false);
        // back from the location permission prompt (or the app was opened with alerts on)
        getWindow().getDecorView().postDelayed(this::maybeAskBackgroundLocation, 1500);
        getWindow().getDecorView().removeCallbacks(screenTick);
        getWindow().getDecorView().post(screenTick);
    }

    /** The page's web wake lock does not work inside the app, so the screen turned off while driving.
     *  Keep it on while alerts run and the car moved in the last 5 minutes (checked every 10 s). */
    private final Runnable screenTick = new Runnable() {
        @Override public void run() {
            applyKeepScreen();
            getWindow().getDecorView().postDelayed(this, 10000);
        }
    };

    private void applyKeepScreen() {
        if (hudOn || KameraGuard.get(this).wantsScreenOn()) getWindow().addFlags(android.view.WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        else getWindow().clearFlags(android.view.WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
    }

    // ---------------------------------------------------------------- HUD (kg-ui.js): windshield screen

    private boolean hudOn = false;

    /** Full brightness and screen on while the HUD is open (this window only; Android restores it on leaving). */
    void setHud(boolean on) {
        hudOn = on;
        android.view.WindowManager.LayoutParams lp = getWindow().getAttributes();
        lp.screenBrightness = on ? android.view.WindowManager.LayoutParams.BRIGHTNESS_OVERRIDE_FULL
                                 : android.view.WindowManager.LayoutParams.BRIGHTNESS_OVERRIDE_NONE;
        getWindow().setAttributes(lp);
        applyKeepScreen();
    }

    // ---------------------------------------------------------------- "Allow all the time" (camera geofences)

    private static final int REQ_BACKGROUND_LOCATION = 4711;
    private boolean bgDialogShowing = false;

    /**
     * The camera circles (KameraFences) wake TCK near a camera even when it is closed, which needs
     * location "Allow all the time". Google Play requires a clear explanation inside the app before
     * that is asked, so it is shown once, after alerts were switched on and normal location was given.
     */
    void maybeAskBackgroundLocation() {
        if (Build.VERSION.SDK_INT < 29 || isFinishing() || bgDialogShowing) return;
        if (!KameraGuard.isEnabled(this)) return;
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_FINE_LOCATION) != PackageManager.PERMISSION_GRANTED) return;
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_BACKGROUND_LOCATION) == PackageManager.PERMISSION_GRANTED) return;
        final SharedPreferences p = getSharedPreferences("kamera_guard", MODE_PRIVATE);
        if (p.getBoolean("bgAsked", false)) return;
        p.edit().putBoolean("bgAsked", true).apply();   // asked once; it can be changed later in the phone's settings
        bgDialogShowing = true;
        try {
            new AlertDialog.Builder(this)
                    .setTitle(R.string.kamera_bg_title)
                    .setMessage(R.string.kamera_bg_text)
                    .setPositiveButton(R.string.kamera_bg_ok, (d, w) -> ActivityCompat.requestPermissions(this,
                            new String[] { Manifest.permission.ACCESS_BACKGROUND_LOCATION }, REQ_BACKGROUND_LOCATION))
                    .setNegativeButton(R.string.kamera_bg_no, null)
                    .setOnDismissListener(d -> bgDialogShowing = false)
                    .show();
        } catch (Exception e) {
            bgDialogShowing = false;
        }
    }

    @Override
    public void onPause() {
        getWindow().getDecorView().removeCallbacks(screenTick);
        KameraGuard.get(this).setVisible(false);
        tellPage(true);
        super.onPause();
    }

    /** www/kg-ui.js (shared with the iPhone app), copied by Capacitor into assets/public. */
    static String uiJs(Context c) {
        String js = asset(c, "public/kg-ui.js");
        if (js == null) return null;
        String ver = "";
        try { ver = c.getPackageManager().getPackageInfo(c.getPackageName(), 0).versionName; } catch (Exception ignored) { }
        return "window.__kgApp={platform:'android',version:'" + ver + "'};\n" + js;
    }

    /** A text file from the app's assets (www/ is copied by Capacitor into assets/public). */
    static String asset(Context c, String path) {
        try (java.io.InputStream in = c.getAssets().open(path)) {
            java.io.ByteArrayOutputStream out = new java.io.ByteArrayOutputStream();
            byte[] buf = new byte[8192]; int n;
            while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
            return out.toString("UTF-8");
        } catch (Exception e) {
            return null;
        }
    }

    static String pausedJs(boolean paused) {
        return "window.__kgSetPaused && window.__kgSetPaused(" + paused + ");";
    }

    private void tellPage(boolean paused) {
        if (bridge == null) return;
        final WebView wv = bridge.getWebView();
        if (wv == null) return;
        wv.post(() -> wv.evaluateJavascript(pausedJs(paused), null));
    }

    /** Messages from the injected page script (called on a WebView background thread). */
    public static final class KameraJs {
        private final Context ctx;
        private final WeakReference<MainActivity> activity;

        KameraJs(MainActivity a) {
            this.ctx = a.getApplicationContext();
            this.activity = new WeakReference<>(a);
        }

        @JavascriptInterface
        public void post(String json) {
            KameraGuard.get(ctx).onMessage(json);
            // alerts were just switched on: offer "Allow all the time" for the camera circles
            if (json != null && json.contains("\"cmd\":\"start\"")) {
                MainActivity a = activity.get();
                if (a != null) a.runOnUiThread(() -> a.getWindow().getDecorView().postDelayed(a::maybeAskBackgroundLocation, 2500));
            }
            // the HUD screen opened or closed: brightness and screen-on belong to the window
            if (json != null && json.contains("\"cmd\":\"hud\"")) {
                MainActivity a = activity.get();
                final boolean on = json.contains("\"on\":true");
                if (a != null) a.runOnUiThread(() -> a.setHud(on));
            }
        }
    }
}

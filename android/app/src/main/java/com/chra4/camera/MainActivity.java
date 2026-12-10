package com.chra4.camera;

import android.content.Context;
import android.os.Bundle;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;

import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;

import com.getcapacitor.BridgeActivity;
import com.getcapacitor.WebViewListener;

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
        wv.addJavascriptInterface(new KameraJs(getApplicationContext()), "KameraAndroid");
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
        tellPage(false);
    }

    @Override
    public void onPause() {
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

        KameraJs(Context ctx) {
            this.ctx = ctx;
        }

        @JavascriptInterface
        public void post(String json) {
            KameraGuard.get(ctx).onMessage(json);
        }
    }
}

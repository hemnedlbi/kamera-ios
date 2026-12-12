package com.chra4.camera;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.os.Build;

import androidx.core.content.ContextCompat;

import com.google.android.gms.location.Geofence;
import com.google.android.gms.location.GeofencingClient;
import com.google.android.gms.location.GeofencingRequest;
import com.google.android.gms.location.LocationServices;

import java.util.ArrayList;
import java.util.Collections;
import java.util.HashSet;
import java.util.List;
import java.util.Set;

/*
 کامێرا — geofences around the nearest cameras (Android)
 Design & Development Hemn A.Muhammad

 Google Play services watch circles around the cameras nearest to the phone, with almost no
 battery. Entering one wakes TCK even when it is not open and Android has stopped its service
 (after a phone restart, or on phones that close background apps): KameraFenceReceiver starts
 KameraService, GPS comes on and the normal camera alert follows. Same idea as the iPhone's
 camera circles in KameraGuard.swift.

 A second, bigger "area" circle around the phone is watched too: leaving it means the car has
 driven on, so the nearest cameras are picked again and the alerts are switched back on.
 Needs location "Allow all the time"; without it nothing is registered and the app works as before.
*/
final class KameraFences {

    static final String CAM_PREFIX = "kg.cam.";
    static final String AREA_ID = "kg.area";
    private static final int MAX_CAMS = 90;          // Android allows 100 circles per app
    private static final String PREFS = "kamera_fences", K_LAT = "lat", K_LON = "lon";

    private KameraFences() { }

    /** Precise location "all the time" (Android 10+) — geofences do not work without it. */
    static boolean allowed(Context c) {
        if (ContextCompat.checkSelfPermission(c, Manifest.permission.ACCESS_FINE_LOCATION) != PackageManager.PERMISSION_GRANTED) return false;
        return Build.VERSION.SDK_INT < 29
                || ContextCompat.checkSelfPermission(c, Manifest.permission.ACCESS_BACKGROUND_LOCATION) == PackageManager.PERMISSION_GRANTED;
    }

    /**
     * Circle size. In the background Android may notice a circle a minute or two late,
     * so the circles are bigger than on iPhone: GPS must be on before the normal alert point.
     */
    static float radius(double alertDist) {
        return (float) Math.min(Math.max(alertDist + 1500, 2000), 3000);
    }

    private static PendingIntent pendingIntent(Context c) {
        Intent i = new Intent(c, KameraFenceReceiver.class).setAction(KameraFenceReceiver.ACTION);
        // Google Play services add the event to this intent, so it must be mutable (Android 12+)
        int flags = PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= 31 ? PendingIntent.FLAG_MUTABLE : 0);
        return PendingIntent.getBroadcast(c, 5, i, flags);
    }

    /** Where the circles were last picked from (also used again after a phone restart). */
    static double[] lastCenter(Context c) {
        SharedPreferences p = c.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        if (!p.contains(K_LAT)) return null;
        return new double[] { Double.longBitsToDouble(p.getLong(K_LAT, 0)), Double.longBitsToDouble(p.getLong(K_LON, 0)) };
    }

    /** Watch the cameras nearest to (lat, lon), plus the "area" circle around it. */
    @SuppressLint("MissingPermission")
    static void update(Context c, double lat, double lon, List<KameraGuard.Cam> cams, double alertDist) {
        if (!KameraGuard.isEnabled(c) || !allowed(c)) { clear(c); return; }
        final float r = radius(alertDist);
        final double la = lat, lo = lon;
        List<KameraGuard.Cam> sorted = new ArrayList<>(cams);
        Collections.sort(sorted, (a, b) -> Double.compare(KameraGuard.dist(la, lo, a.lat, a.lon), KameraGuard.dist(la, lo, b.lat, b.lon)));

        List<KameraGuard.Cam> picked = new ArrayList<>();
        Set<String> ids = new HashSet<>();
        for (KameraGuard.Cam cam : sorted) {
            if (picked.size() >= MAX_CAMS) break;
            boolean sameSpot = false;    // cameras at the same spot (one per direction) share one circle
            for (KameraGuard.Cam p : picked) if (KameraGuard.dist(p.lat, p.lon, cam.lat, cam.lon) < 150) { sameSpot = true; break; }
            String id = CAM_PREFIX + cam.id;
            if (sameSpot || id.length() > 100 || !ids.add(id)) continue;
            picked.add(cam);
        }

        List<Geofence> fences = new ArrayList<>();
        for (KameraGuard.Cam cam : picked) {
            fences.add(new Geofence.Builder()
                    .setRequestId(CAM_PREFIX + cam.id)
                    .setCircularRegion(cam.lat, cam.lon, r)
                    .setExpirationDuration(Geofence.NEVER_EXPIRE)
                    .setTransitionTypes(Geofence.GEOFENCE_TRANSITION_ENTER)
                    .build());
        }
        // every camera that is not watched lies beyond the "area" circle
        double farthest = picked.isEmpty() ? 0 : KameraGuard.dist(lat, lon, picked.get(picked.size() - 1).lat, picked.get(picked.size() - 1).lon);
        float areaR = picked.size() < MAX_CAMS ? 3000f : (float) Math.min(Math.max(farthest - r, 1000), 3000);
        fences.add(new Geofence.Builder()
                .setRequestId(AREA_ID)
                .setCircularRegion(lat, lon, areaR)
                .setExpirationDuration(Geofence.NEVER_EXPIRE)
                .setTransitionTypes(Geofence.GEOFENCE_TRANSITION_EXIT)
                .build());

        c.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
                .putLong(K_LAT, Double.doubleToRawLongBits(lat)).putLong(K_LON, Double.doubleToRawLongBits(lon)).apply();

        // no event for circles the phone is already inside: GPS is running then anyway
        final GeofencingRequest req = new GeofencingRequest.Builder().setInitialTrigger(0).addGeofences(fences).build();
        final PendingIntent pi = pendingIntent(c);
        try {
            final GeofencingClient gc = LocationServices.getGeofencingClient(c);
            gc.removeGeofences(pi).addOnCompleteListener(t -> {
                try { gc.addGeofences(req, pi); } catch (Exception ignored) { }
            });
        } catch (Exception ignored) {
            // no Google Play services on this phone (some Huawei phones): alerts work as before
        }
    }

    /** Alerts were stopped (or permission taken away): watch nothing. */
    static void clear(Context c) {
        c.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().clear().apply();
        try { LocationServices.getGeofencingClient(c).removeGeofences(pendingIntent(c)); } catch (Exception ignored) { }
    }
}

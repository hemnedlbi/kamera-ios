package com.chra4.camera;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.location.Location;

import com.google.android.gms.location.Geofence;
import com.google.android.gms.location.GeofencingEvent;

import java.util.List;

/*
 کامێرا — the phone entered a camera circle or left the area circle (KameraFences)
 Design & Development Hemn A.Muhammad

 Android lets an app start its location service from a geofence event even when the app
 is not open, so the alerts switch themselves back on here. If Android refuses anyway,
 KameraGuard shows one notification: a tap turns the alerts on.
*/
public class KameraFenceReceiver extends BroadcastReceiver {

    static final String ACTION = "com.chra4.camera.FENCE";

    @Override
    public void onReceive(Context c, Intent intent) {
        if (intent == null || !ACTION.equals(intent.getAction())) return;
        GeofencingEvent ev = GeofencingEvent.fromIntent(intent);
        if (ev == null || ev.hasError()) return;
        if (!KameraGuard.isEnabled(c)) { KameraFences.clear(c); return; }   // the person pressed Stop
        boolean nearCamera = false, leftArea = false;
        List<Geofence> list = ev.getTriggeringGeofences();
        if (list != null) {
            for (Geofence g : list) {
                String id = g.getRequestId();
                if (KameraFences.AREA_ID.equals(id)) leftArea = true;
                else if (id != null && id.startsWith(KameraFences.CAM_PREFIX)) nearCamera = true;
            }
        }
        if (!nearCamera && !leftArea) return;
        KameraGuard guard = KameraGuard.get(c);
        Location here = ev.getTriggeringLocation();
        if (leftArea && here != null) guard.updateFences(here.getLatitude(), here.getLongitude());  // next nearest cameras
        guard.wakeFromFence(nearCamera);
    }
}

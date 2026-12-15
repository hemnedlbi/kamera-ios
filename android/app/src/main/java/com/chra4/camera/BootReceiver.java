package com.chra4.camera;

import android.annotation.SuppressLint;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.os.Build;

import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;

/*
 کامێرا — after a phone restart (or an app update)
 Design & Development Hemn A.Muhammad

 Android does not let an app read GPS in the background by itself after a restart.
 If camera alerts were on, this shows one notification: a tap starts KameraService
 directly (no need to open the app), which Android allows because the person tapped it.
*/
public class BootReceiver extends BroadcastReceiver {

    static final int NOTE_ID = 78;
    private static final String CHANNEL = "kamera_resume";

    @SuppressLint("MissingPermission")
    @Override
    public void onReceive(Context c, Intent intent) {
        String a = intent != null ? intent.getAction() : null;
        if (!Intent.ACTION_BOOT_COMPLETED.equals(a) && !Intent.ACTION_MY_PACKAGE_REPLACED.equals(a)) return;
        if (!KameraGuard.isEnabled(c)) return;
        // Android forgets geofences on a restart: watch the nearest cameras again, so alerts come
        // back by themselves near a camera even without the tap below (KameraFences)
        KameraGuard.get(c).restoreFences();
        // paused with «وەستان»: the geofences switch alerts on by themselves on the next drive
        if (KameraGuard.isPaused(c) && KameraFences.allowed(c)) return;
        notifyResume(c, c.getString(R.string.kamera_resume_title), c.getString(R.string.kamera_resume_text));
    }

    /** One notification whose tap starts KameraService directly (no need to open the app). */
    @SuppressLint("MissingPermission")
    static void notifyResume(Context c, String title, String text) {
        if (!NotificationManagerCompat.from(c).areNotificationsEnabled()) return;

        if (Build.VERSION.SDK_INT >= 26) {
            NotificationChannel ch = new NotificationChannel(CHANNEL, c.getString(R.string.kamera_channel_resume), NotificationManager.IMPORTANCE_DEFAULT);
            NotificationManager nm = c.getSystemService(NotificationManager.class);
            if (nm != null) nm.createNotificationChannel(ch);
        }
        Intent svc = new Intent(c, KameraService.class).setAction(KameraService.ACTION_RESUME);
        int fl = PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE;
        PendingIntent pi = Build.VERSION.SDK_INT >= 26
                ? PendingIntent.getForegroundService(c, 3, svc, fl)
                : PendingIntent.getService(c, 3, svc, fl);
        NotificationCompat.Builder b = new NotificationCompat.Builder(c, CHANNEL)
                .setSmallIcon(R.drawable.ic_stat_kamera)
                .setColor(0xFF16A34A)
                .setContentTitle(title)
                .setContentText(text)
                .setStyle(new NotificationCompat.BigTextStyle().bigText(text))
                .setPriority(NotificationCompat.PRIORITY_DEFAULT)
                .setCategory(NotificationCompat.CATEGORY_REMINDER)
                .setAutoCancel(true)
                .setContentIntent(pi);
        try {
            NotificationManagerCompat.from(c).notify(NOTE_ID, b.build());
        } catch (SecurityException ignored) { }
    }
}

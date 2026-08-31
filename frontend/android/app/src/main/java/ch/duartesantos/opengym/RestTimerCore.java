package ch.duartesantos.opengym;

import android.app.AlarmManager;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.media.AudioAttributes;
import android.media.RingtoneManager;
import android.os.Build;
import android.os.VibrationAttributes;
import android.os.VibrationEffect;
import android.os.Vibrator;
import android.os.VibratorManager;
import android.provider.Settings;

import androidx.core.app.NotificationCompat;

/**
 * Everything the rest countdown needs that has to keep working with no app process alive.
 *
 * The web layer runs the timer in a setInterval inside the WebView, and Android freezes that
 * WebView the moment you switch to another app -- so the "rest is over" beep never fired where
 * it mattered most. The countdown itself was already fine (Android renders it from `endsAt`),
 * but the alerts were not. So the cues are AlarmManager alarms instead: they survive the
 * process being frozen, and they survive it being killed outright.
 *
 * Which is also why every piece of state here lives in SharedPreferences. A receiver woken by
 * an alarm can land in a process Android built from scratch a millisecond ago, where no static
 * field this class ever set still holds anything.
 *
 * Shared by {@link RestTimerPlugin} (the app calling in) and {@link RestTimerReceiver} (the
 * alarms and the notification buttons calling back).
 */
final class RestTimerCore {

    private RestTimerCore() {}

    static final String PREFS = "opengym_rest_timer";
    private static final String K_ENDS_AT = "endsAt";
    private static final String K_TOTAL = "totalMs";
    private static final String K_LABEL = "label";
    private static final String K_NEXT = "nextLabel";
    private static final String K_SOUND = "sound";
    private static final String K_FOREGROUND = "foreground";

    static final String ACTION_CUE_30 = "ch.duartesantos.opengym.REST_CUE_30";
    static final String ACTION_CUE_10 = "ch.duartesantos.opengym.REST_CUE_10";
    static final String ACTION_END    = "ch.duartesantos.opengym.REST_END";
    static final String ACTION_ADD    = "ch.duartesantos.opengym.REST_ADD";
    static final String ACTION_SKIP   = "ch.duartesantos.opengym.REST_SKIP";
    static final String EXTRA_DELTA_MS = "deltaMs";

    // Distinct per alarm and per button: PendingIntents with the same request code and an equal
    // Intent are the same PendingIntent, so reusing one would silently overwrite the previous.
    private static final int RC_CUE_30 = 1;
    private static final int RC_CUE_10 = 2;
    private static final int RC_END    = 3;
    private static final int RC_MINUS  = 4;
    private static final int RC_PLUS   = 5;
    private static final int RC_SKIP   = 6;
    private static final int RC_OPEN   = 7;

    private static final long CUE_30_MS = 30_000L;
    private static final long CUE_10_MS = 10_000L;
    static final long STEP_MS = 15_000L;

    // Android freezes a channel's importance the first time it is created, so raising it means
    // a new id -- the old one is deleted below rather than left behind in the app's settings.
    private static final String CHANNEL_ID = "opengym_rest_v2";
    private static final String OLD_CHANNEL_ID = "opengym_rest";
    private static final String ALERT_CHANNEL_ID = "opengym_rest_done";
    private static final int NOTIFICATION_ID = 4200;
    private static final int ALERT_ID = 4201;
    private static final int ACCENT = 0xFF32D74B;   // the app's lime accent

    // A double tap, not a single blip: through a pocket and a pair of shorts, one 120ms pulse
    // is indistinguishable from nothing.
    private static final long[] CUE_PATTERN = { 0, 70, 90, 70 };
    private static final long[] END_PATTERN = { 0, 250, 120, 250, 120, 450 };

    /* ------------------------------------------------------------------ state -- */

    private static SharedPreferences prefs(Context ctx) {
        return ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    static long endsAt(Context ctx) { return prefs(ctx).getLong(K_ENDS_AT, 0L); }
    // ponytail: written and read only by shift(), which keeps it consistent for nothing right
    // now. Kept because the floating bubble draws a ring and will need the denominator.
    static long total(Context ctx)  { return prefs(ctx).getLong(K_TOTAL, 0L); }
    static String label(Context ctx)     { return prefs(ctx).getString(K_LABEL, ""); }
    static String nextLabel(Context ctx) { return prefs(ctx).getString(K_NEXT, ""); }
    static boolean sound(Context ctx)    { return prefs(ctx).getBoolean(K_SOUND, true); }

    /**
     * The app being on screen means the web layer's own beep is running and audible. Only the
     * final alert would double up (the 30s and 10s cues have no web equivalent), so this gates
     * that one alone.
     */
    static void setForeground(Context ctx, boolean fg) {
        prefs(ctx).edit().putBoolean(K_FOREGROUND, fg).apply();
    }
    static boolean isForeground(Context ctx) { return prefs(ctx).getBoolean(K_FOREGROUND, false); }

    private static void clear(Context ctx) {
        prefs(ctx).edit()
            .remove(K_ENDS_AT).remove(K_TOTAL).remove(K_LABEL).remove(K_NEXT).remove(K_SOUND)
            .apply();
    }

    /* ----------------------------------------------------------------- public -- */

    /** Begin (or replace) a rest countdown: persist it, post the notification, arm the cues. */
    static void start(Context ctx, long endsAt, long totalMs, String label, String nextLabel, boolean sound) {
        prefs(ctx).edit()
            .putLong(K_ENDS_AT, endsAt)
            .putLong(K_TOTAL, totalMs)
            .putString(K_LABEL, label == null ? "" : label)
            .putString(K_NEXT, nextLabel == null ? "" : nextLabel)
            .putBoolean(K_SOUND, sound)
            .apply();
        ensureChannels(ctx);
        post(ctx);
        scheduleAlarms(ctx, endsAt);
    }

    /** Shift the deadline by `deltaMs` and re-arm everything. Returns the new deadline, or 0. */
    static long shift(Context ctx, long deltaMs) {
        long endsAt = endsAt(ctx);
        if (endsAt <= 0) return 0L;
        long shifted = endsAt + deltaMs;
        // Taking off more time than is left means "I am ready now" -- same as skipping.
        if (shifted <= System.currentTimeMillis() + 1000L) { stop(ctx); return 0L; }
        prefs(ctx).edit()
            .putLong(K_ENDS_AT, shifted)
            .putLong(K_TOTAL, Math.max(1000L, total(ctx) + deltaMs))
            .apply();
        post(ctx);
        scheduleAlarms(ctx, shifted);
        return shifted;
    }

    /** Tear the whole thing down: alarms, notification and stored state. */
    static void stop(Context ctx) {
        cancelAlarms(ctx);
        NotificationManager nm = manager(ctx);
        if (nm != null) { nm.cancel(NOTIFICATION_ID); nm.cancel(ALERT_ID); }
        clear(ctx);
    }

    /* ---------------------------------------------------------- notification -- */

    /** (Re)draw the ongoing countdown from whatever is currently stored. */
    static void post(Context ctx) {
        long endsAt = endsAt(ctx);
        if (endsAt <= 0) return;
        long remaining = endsAt - System.currentTimeMillis();
        if (remaining <= 0) return;

        String label = label(ctx);

        NotificationCompat.Builder b = new NotificationCompat.Builder(ctx, CHANNEL_ID)
            .setSmallIcon(ctx.getApplicationInfo().icon)
            .setContentTitle(label.isEmpty() ? ctx.getString(R.string.app_name) : label)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setShowWhen(true)
            .setWhen(endsAt)
            // No setSilent(): NotificationCompat implements it by dropping the notification into
            // a silent notification GROUP, and a grouped child cannot be promoted to a Live
            // Update. It was redundant anyway -- the channel has no sound and no vibration, so
            // this can not make a noise even if it wanted to.
            .setCategory(NotificationCompat.CATEGORY_STOPWATCH)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setColor(ACCENT)
            // Deliberately NOT setColorized: besides shouting, a colorized notification is
            // disqualified from Android 16's promoted "Live Update" status chip.
            // DEFAULT, not LOW: a LOW notification sinks to the bottom of the shade and is
            // dropped from the status bar on some launchers -- which is the one place a rest
            // countdown has to be readable. setSilent keeps it from making a sound for it.
            .setPriority(NotificationCompat.PRIORITY_DEFAULT);

        // No subText: the header row is shared with the countdown, and "Siguiente: sentadilla
        // pendulo (maquina)" squeezed the one number this notification exists for down to a
        // sliver. The next exercise still rides on the "rest over" alert, where nothing competes
        // with it.

        // Plainly opens the app. Routing the tap to the bubble instead was tried and dropped: the
        // broadcast never fired from the notification body (the action buttons on the same
        // notification do), and it stopped being worth chasing once the bubble started showing
        // itself the moment you leave the app.
        Intent open = launchIntent(ctx);
        if (open != null) b.setContentIntent(PendingIntent.getActivity(ctx, RC_OPEN, open, piFlags()));

        // Stock platform icons rather than new assets -- and they happen to read correctly:
        // rewind, fast-forward, skip-to-next.
        b.addAction(android.R.drawable.ic_media_rew,
            ctx.getString(R.string.rest_minus_15), broadcast(ctx, RC_MINUS, ACTION_ADD, -STEP_MS));
        b.addAction(android.R.drawable.ic_media_ff,
            ctx.getString(R.string.rest_plus_15), broadcast(ctx, RC_PLUS, ACTION_ADD, STEP_MS));
        b.addAction(android.R.drawable.ic_media_next,
            ctx.getString(R.string.rest_skip), broadcast(ctx, RC_SKIP, ACTION_SKIP, 0));

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
            b.setUsesChronometer(true);
            b.setChronometerCountDown(true);
        }

        // Android 16 Live Update: this is what moves the countdown to the top of the shade and
        // puts a chip beside the clock. Standard style qualifies for promotion, so no style is
        // set here on purpose.
        //
        // There is deliberately no progress bar. Android never animates one -- it only shows what
        // the last post drew -- so a bar would sit frozen at 0% for the first minute of a 90s rest
        // and only jump when something else happened to redraw the notification. Keeping it honest
        // means republishing every second, which is exactly the cost the system-rendered
        // chronometer exists to avoid. The ticking number is exact and free; a bar beside it is
        // the same fact drawn worse.
        //
        // No setShortCriticalText either: leaving it out is what makes the chip show the ticking
        // countdown instead of a string frozen at whatever it said when we posted.
        b.setRequestPromotedOngoing(true);

        // setOngoing means the user cannot swipe this away. If the app is force-closed mid-rest
        // nothing is left to call stop(), so hand Android its own deadline: it clears the
        // notification when the countdown runs out, with or without us.
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            b.setTimeoutAfter(Math.max(1000L, remaining));
        }

        NotificationManager nm = manager(ctx);
        if (nm != null) nm.notify(NOTIFICATION_ID, b.build());
    }

    /**
     * The countdown reached zero. Alerts, then tears everything down.
     *
     * Order matters: stop() clears the stored state and cancels both notification ids, so the
     * "rest over" alert has to be read out of prefs before it and posted after it, or stop()
     * cancels the very notification this method exists to show.
     */
    static void finish(Context ctx) {
        // With the app on screen the web layer already beeps and buzzes for this exact moment;
        // firing here too would double it up.
        boolean announce = !isForeground(ctx);
        boolean sound = sound(ctx);
        String next = nextLabel(ctx);
        if (announce) vibrateEnd(ctx);
        stop(ctx);
        if (announce && sound) postDoneAlert(ctx, next);
    }

    /** The one alert the user is actually waiting for: rest is over, get back under the bar. */
    private static void postDoneAlert(Context ctx, String next) {
        NotificationCompat.Builder b = new NotificationCompat.Builder(ctx, ALERT_CHANNEL_ID)
            .setSmallIcon(ctx.getApplicationInfo().icon)
            .setContentTitle(ctx.getString(R.string.rest_over))
            .setAutoCancel(true)
            .setCategory(NotificationCompat.CATEGORY_ALARM)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setColor(ACCENT)
            .setPriority(NotificationCompat.PRIORITY_HIGH);
        if (!next.isEmpty()) b.setContentText(next);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) b.setTimeoutAfter(60_000L);

        Intent open = launchIntent(ctx);
        if (open != null) b.setContentIntent(PendingIntent.getActivity(ctx, RC_OPEN, open, piFlags()));

        NotificationManager nm = manager(ctx);
        if (nm != null) nm.notify(ALERT_ID, b.build());
    }

    static void ensureChannels(Context ctx) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationManager nm = manager(ctx);
        if (nm == null) return;
        nm.deleteNotificationChannel(OLD_CHANNEL_ID);

        NotificationChannel ongoing = new NotificationChannel(
            CHANNEL_ID, ctx.getString(R.string.chan_rest), NotificationManager.IMPORTANCE_DEFAULT);
        ongoing.setDescription(ctx.getString(R.string.chan_rest_desc));
        ongoing.setSound(null, null);          // visible and high in the shade, but never audible
        ongoing.enableVibration(false);
        ongoing.setShowBadge(false);
        nm.createNotificationChannel(ongoing);

        // The sound rides on the channel rather than a MediaPlayer so it obeys Do Not Disturb,
        // the notification volume and whatever is plugged in. A raw MediaPlayer ignores all
        // three and blasts the gym at full volume during someone else's meeting.
        NotificationChannel done = new NotificationChannel(
            ALERT_CHANNEL_ID, ctx.getString(R.string.chan_rest_done), NotificationManager.IMPORTANCE_HIGH);
        done.setDescription(ctx.getString(R.string.chan_rest_done_desc));
        done.setSound(
            RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION),
            new AudioAttributes.Builder()
                .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                .setUsage(AudioAttributes.USAGE_NOTIFICATION_EVENT)
                .build());
        done.enableVibration(false);           // vibrateEnd() below owns the pattern
        done.setShowBadge(false);
        nm.createNotificationChannel(done);
    }

    /* ---------------------------------------------------------------- alarms -- */

    /**
     * Three exact alarms: a nudge at 30s left, another at 10s, and the finish. Cues that fall in
     * the past (a rest shorter than the threshold, or one already past it) are simply not armed.
     */
    static void scheduleAlarms(Context ctx, long endsAt) {
        cancelAlarms(ctx);
        AlarmManager am = (AlarmManager) ctx.getSystemService(Context.ALARM_SERVICE);
        if (am == null) return;
        long now = System.currentTimeMillis();
        arm(am, ctx, endsAt - CUE_30_MS, now, RC_CUE_30, ACTION_CUE_30);
        arm(am, ctx, endsAt - CUE_10_MS, now, RC_CUE_10, ACTION_CUE_10);
        arm(am, ctx, endsAt,             now, RC_END,    ACTION_END);
    }

    private static void arm(AlarmManager am, Context ctx, long at, long now, int rc, String action) {
        if (at <= now) return;
        PendingIntent pi = broadcast(ctx, rc, action, 0);
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                // allowWhileIdle so a phone that dozed off in a pocket mid-rest still buzzes.
                am.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pi);
            } else {
                am.setExact(AlarmManager.RTC_WAKEUP, at, pi);
            }
        } catch (SecurityException e) {
            // Exact alarms revoked by the user: an approximate cue beats no cue.
            am.set(AlarmManager.RTC_WAKEUP, at, pi);
        }
    }

    static void cancelAlarms(Context ctx) {
        AlarmManager am = (AlarmManager) ctx.getSystemService(Context.ALARM_SERVICE);
        if (am == null) return;
        am.cancel(broadcast(ctx, RC_CUE_30, ACTION_CUE_30, 0));
        am.cancel(broadcast(ctx, RC_CUE_10, ACTION_CUE_10, 0));
        am.cancel(broadcast(ctx, RC_END, ACTION_END, 0));
    }

    /* ------------------------------------------------------------- vibration -- */

    static void vibrateCue(Context ctx) { vibrate(ctx, CUE_PATTERN); }
    static void vibrateEnd(Context ctx) { vibrate(ctx, END_PATTERN); }

    private static void vibrate(Context ctx, long[] pattern) {
        Vibrator v;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            VibratorManager vm = (VibratorManager) ctx.getSystemService(Context.VIBRATOR_MANAGER_SERVICE);
            v = vm == null ? null : vm.getDefaultVibrator();
        } else {
            v = (Vibrator) ctx.getSystemService(Context.VIBRATOR_SERVICE);
        }
        if (v == null || !v.hasVibrator()) return;
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
            v.vibrate(pattern, -1);
            return;
        }
        VibrationEffect effect = VibrationEffect.createWaveform(pattern, -1);
        // Without an explicit usage the platform files this under USAGE_UNKNOWN, which rides the
        // "touch feedback" intensity slider and gets suppressed outright by some OEM power and
        // Do-Not-Disturb profiles -- the cue fires, the phone stays still. Declaring it an alarm
        // is what makes it survive a pocket.
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            v.vibrate(effect, new VibrationAttributes.Builder()
                .setUsage(VibrationAttributes.USAGE_ALARM)
                .build());
        } else {
            v.vibrate(effect, new AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_ALARM)
                .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                .build());
        }
    }

    /* ----------------------------------------------------------------- utils -- */

    /* ----------------------------------------------------------------- bubble -- */

    /**
     * The overlay permission doubles as the bubble's on/off switch: there is nothing to persist,
     * because "may draw over other apps" is exactly the question, and a stored flag could only
     * ever disagree with it.
     */
    static boolean canBubble(Context ctx) {
        return Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && Settings.canDrawOverlays(ctx);
    }

    /** Raise the floating bubble. Falls back to opening the app if it cannot. */
    static void openBubble(Context ctx) {
        if (canBubble(ctx)) {
            try {
                ctx.startService(new Intent(ctx, RestBubbleService.class));
                return;
            } catch (Throwable t) { /* fall through to the app */ }
        }
        Intent open = launchIntent(ctx);
        if (open == null) return;
        open.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        try { ctx.startActivity(open); } catch (Throwable t) { /* nothing sensible left to do */ }
    }

    /** Take the bubble down (returning to the app, or the rest ending). */
    static void closeBubble(Context ctx) {
        try { ctx.stopService(new Intent(ctx, RestBubbleService.class)); } catch (Throwable t) { /* */ }
    }

    private static Intent launchIntent(Context ctx) {
        Intent open = ctx.getPackageManager().getLaunchIntentForPackage(ctx.getPackageName());
        if (open != null) open.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        return open;
    }

    private static NotificationManager manager(Context ctx) {
        return (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
    }

    private static int piFlags() {
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) flags |= PendingIntent.FLAG_IMMUTABLE;
        return flags;
    }

    private static PendingIntent broadcast(Context ctx, int rc, String action, long deltaMs) {
        Intent i = new Intent(ctx, RestTimerReceiver.class).setAction(action);
        if (deltaMs != 0) i.putExtra(EXTRA_DELTA_MS, deltaMs);
        return PendingIntent.getBroadcast(ctx, rc, i, piFlags());
    }
}

package ch.duartesantos.opengym;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/**
 * The one place the rest timer is allowed to act without the app: the three cue alarms and the
 * three notification buttons all land here.
 *
 * This can run in a process Android created milliseconds ago to deliver the broadcast, long
 * after killing the app -- so it reads its state from {@link RestTimerCore}'s SharedPreferences
 * and never assumes the web layer, or even the plugin, still exists. Telling JavaScript what
 * happened is best-effort; the web side reconciles against the stored deadline on resume.
 */
public class RestTimerReceiver extends BroadcastReceiver {

    @Override
    public void onReceive(Context context, Intent intent) {
        String action = intent == null ? null : intent.getAction();
        if (action == null) return;
        Context ctx = context.getApplicationContext();

        switch (action) {
            case RestTimerCore.ACTION_CUE_30:
            case RestTimerCore.ACTION_CUE_10:
                // A heads-up buzz with the phone in a pocket. No sound and no new notification:
                // the point is to be felt, not to interrupt whatever is on screen.
                if (RestTimerCore.endsAt(ctx) > 0) RestTimerCore.vibrateCue(ctx);
                break;

            case RestTimerCore.ACTION_END:
                if (RestTimerCore.endsAt(ctx) <= 0) break;
                RestTimerCore.finish(ctx);
                RestTimerPlugin.emitSkipped();
                break;

            case RestTimerCore.ACTION_ADD: {
                long delta = intent.getLongExtra(RestTimerCore.EXTRA_DELTA_MS, 0L);
                if (delta == 0L) break;
                long endsAt = RestTimerCore.shift(ctx, delta);
                if (endsAt > 0) RestTimerPlugin.emitChanged(endsAt);
                else RestTimerPlugin.emitSkipped();
                break;
            }

            case RestTimerCore.ACTION_SKIP:
                RestTimerCore.stop(ctx);
                RestTimerPlugin.emitSkipped();
                break;

            default:
                break;
        }
    }
}

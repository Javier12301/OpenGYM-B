package ch.duartesantos.opengym;

import android.content.Intent;
import android.net.Uri;
import android.provider.Settings;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

// The web layer's window into the rest countdown. Everything that has to survive the app being
// backgrounded -- the ticking notification, the 30s/10s/finish cues, the notification buttons --
// lives in RestTimerCore and RestTimerReceiver, because Android freezes this WebView the moment
// you switch to WhatsApp and may kill the process outright.
//
// The events below are best-effort: when the receiver fires, this plugin may not exist. The web
// side calls get() on resume and reconciles, which is what actually keeps the two in sync.
@CapacitorPlugin(name = "RestTimer")
public class RestTimerPlugin extends Plugin {

    private static RestTimerPlugin instance;

    @Override
    public void load() {
        instance = this;
        RestTimerCore.ensureChannels(getContext());
    }

    @Override
    protected void handleOnDestroy() {
        if (instance == this) instance = null;
        super.handleOnDestroy();
    }

    @Override
    protected void handleOnResume() {
        super.handleOnResume();
        RestTimerCore.setForeground(getContext(), true);
        // The notification decides where a tap goes when it is posted, so a rest that was already
        // running when the user granted the overlay permission would keep opening the app until
        // the next set. Coming back to the foreground is exactly when that may have just changed.
        RestTimerCore.post(getContext());
        // On screen, the app itself is the timer -- an overlay would just cover it.
        RestTimerCore.closeBubble(getContext());
    }

    @Override
    protected void handleOnPause() {
        RestTimerCore.setForeground(getContext(), false);
        // Leaving the app mid-rest is the whole reason the bubble exists, so it shows itself
        // rather than waiting to be summoned. Starting it from here is also the one moment the
        // service start is unambiguously allowed: we are still foreground as this runs.
        if (RestTimerCore.endsAt(getContext()) > 0) RestTimerCore.openBubble(getContext());
        super.handleOnPause();
    }

    @PluginMethod
    public void start(PluginCall call) {
        long endsAt = call.getLong("endsAt", 0L);
        String label = call.getString("label", "");
        String nextLabel = call.getString("nextLabel", "");
        Boolean sound = call.getBoolean("sound", Boolean.TRUE);

        if (endsAt <= 0 || endsAt <= System.currentTimeMillis()) {
            RestTimerCore.stop(getContext());
            call.resolve();
            return;
        }

        long total = Math.max(1000L, endsAt - System.currentTimeMillis());
        RestTimerCore.setForeground(getContext(), true);
        RestTimerCore.start(getContext(), endsAt, total, label, nextLabel, sound == null || sound);
        call.resolve();
    }

    @PluginMethod
    public void stop(PluginCall call) {
        RestTimerCore.stop(getContext());
        call.resolve();
    }

    /**
     * The deadline as the native side currently knows it -- the source of truth after a spell in
     * the background, where a tap on the notification's +15s never reached the frozen WebView.
     */
    @PluginMethod
    public void get(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("endsAt", RestTimerCore.endsAt(getContext()));
        call.resolve(ret);
    }

    /**
     * Whether the floating bubble can be shown. There is no separate stored setting: the OS
     * permission is the setting, so the Settings switch reads this and nothing can drift.
     */
    @PluginMethod
    public void overlayStatus(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("granted", RestTimerCore.canBubble(getContext()));
        call.resolve(ret);
    }

    /**
     * "Display over other apps" has no in-app dialog -- it is a system settings screen with no
     * result callback, so the web layer re-reads overlayStatus() when the app resumes.
     */
    @PluginMethod
    public void requestOverlay(PluginCall call) {
        try {
            Intent i = new Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION,
                Uri.parse("package:" + getContext().getPackageName()));
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(i);
        } catch (Throwable t) { /* no such screen on this ROM; the switch just stays off */ }
        call.resolve();
    }

    /* --------------------------------------------------- receiver -> web layer -- */

    static void emitChanged(long endsAt) {
        RestTimerPlugin p = instance;
        if (p == null) return;                 // app is gone; resume() will reconcile
        JSObject data = new JSObject();
        data.put("endsAt", endsAt);
        p.notifyListeners("restTimerChanged", data);
    }

    static void emitSkipped() {
        RestTimerPlugin p = instance;
        if (p == null) return;
        p.notifyListeners("restTimerSkipped", new JSObject());
    }
}

package ch.duartesantos.opengym;

import android.content.Context;
import android.content.Intent;
import android.graphics.PixelFormat;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.app.Service;
import android.os.IBinder;
import android.provider.Settings;
import android.view.Gravity;
import android.view.LayoutInflater;
import android.view.MotionEvent;
import android.view.View;
import android.util.DisplayMetrics;
import android.view.WindowManager;
import android.widget.ProgressBar;
import android.widget.TextView;

import java.util.Locale;

/**
 * Draggable overlay showing the same countdown the notification already tracks. Not a
 * foreground service and posts no notification of its own -- it is purely a second view onto
 * {@link RestTimerCore}'s state, so it can come and go freely without touching the timer's
 * lifecycle (the notification and its alarms are what actually keep the rest alive).
 */
public class RestBubbleService extends Service {

    private WindowManager windowManager;
    private View bubbleView;
    private WindowManager.LayoutParams layoutParams;
    private final Handler handler = new Handler(Looper.getMainLooper());

    private TextView clockView;
    private TextView minusView;
    private TextView plusView;
    private ProgressBar ringView;

    private final Runnable tick = new Runnable() {
        @Override public void run() {
            if (!refresh()) { stopSelf(); return; }
            handler.postDelayed(this, 1000L);
        }
    };

    @Override public int onStartCommand(Intent intent, int flags, int startId) {
        // Both guards can flip true→false between the JS call that launched this service and
        // this line running, so they are re-checked here rather than trusted from the caller.
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O
                || !Settings.canDrawOverlays(this)
                || RestTimerCore.endsAt(this) <= 0) {
            stopSelf();
            return START_NOT_STICKY;
        }
        try {
            showBubble();
        } catch (Throwable t) {
            // The bubble is a convenience layer on top of a timer that already works without
            // it -- any failure here must never take the rest countdown down with it.
            stopSelf();
        }
        return START_NOT_STICKY;
    }

    @Override public IBinder onBind(Intent intent) { return null; }

    private void showBubble() {
        windowManager = (WindowManager) getSystemService(Context.WINDOW_SERVICE);
        if (windowManager == null) { stopSelf(); return; }

        bubbleView = LayoutInflater.from(this).inflate(R.layout.rest_bubble, null);
        clockView = bubbleView.findViewById(R.id.bubble_clock);
        minusView = bubbleView.findViewById(R.id.bubble_minus);
        plusView = bubbleView.findViewById(R.id.bubble_plus);
        ringView = bubbleView.findViewById(R.id.bubble_ring);

        layoutParams = new WindowManager.LayoutParams(
            WindowManager.LayoutParams.WRAP_CONTENT,
            WindowManager.LayoutParams.WRAP_CONTENT,
            WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE | WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS,
            PixelFormat.TRANSLUCENT);
        layoutParams.gravity = Gravity.TOP | Gravity.START;

        DisplayMetrics dm = getResources().getDisplayMetrics();
        layoutParams.x = (int) (dm.widthPixels - 200 * dm.density);
        layoutParams.y = (int) (dm.heightPixels / 3);

        minusView.setOnClickListener(v -> sendShift(-RestTimerCore.STEP_MS));
        plusView.setOnClickListener(v -> sendShift(RestTimerCore.STEP_MS));
        bubbleView.setOnTouchListener(new DragListener());

        windowManager.addView(bubbleView, layoutParams);
        if (!refresh()) { stopSelf(); return; }
        handler.postDelayed(tick, 1000L);
    }

    /** Redraw from the current stored deadline. Returns false once the rest is over. */
    private boolean refresh() {
        long endsAt = RestTimerCore.endsAt(this);
        if (endsAt <= 0) return false;
        long remaining = endsAt - System.currentTimeMillis();
        if (remaining <= 0) return false;

        long total = Math.max(1L, RestTimerCore.total(this));
        int progress = (int) Math.max(0L, Math.min(1000L, remaining * 1000L / total));
        ringView.setProgress(progress);

        long seconds = (remaining + 999) / 1000;
        clockView.setText(String.format(Locale.US, "%d:%02d", seconds / 60, seconds % 60));
        return true;
    }

    private void sendShift(long deltaMs) {
        Intent i = new Intent(this, RestTimerReceiver.class)
            .setAction(RestTimerCore.ACTION_ADD)
            .putExtra(RestTimerCore.EXTRA_DELTA_MS, deltaMs);
        sendBroadcast(i);
    }

    private void openApp() {
        Intent open = getPackageManager().getLaunchIntentForPackage(getPackageName());
        if (open != null) {
            open.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
            startActivity(open);
        }
    }

    @Override public void onDestroy() {
        super.onDestroy();
        handler.removeCallbacks(tick);
        if (windowManager != null && bubbleView != null) {
            try {
                windowManager.removeView(bubbleView);
            } catch (Throwable t) {
                // Already detached (e.g. the window was torn down by the system) -- fine.
            }
        }
    }

    /**
     * Drag-to-reposition with edge snapping. A tap (movement under the touch-slop threshold)
     * opens the app instead of leaving the bubble exactly where it was.
     */
    private class DragListener implements View.OnTouchListener {
        private int startX, startY;
        private float startTouchX, startTouchY;
        private boolean dragging;

        @Override public boolean onTouch(View v, MotionEvent event) {
            float density = getResources().getDisplayMetrics().density;
            float slop = 8 * density;

            switch (event.getAction()) {
                case MotionEvent.ACTION_DOWN:
                    startX = layoutParams.x;
                    startY = layoutParams.y;
                    startTouchX = event.getRawX();
                    startTouchY = event.getRawY();
                    dragging = false;
                    return true;

                case MotionEvent.ACTION_MOVE: {
                    float dx = event.getRawX() - startTouchX;
                    float dy = event.getRawY() - startTouchY;
                    if (!dragging && Math.hypot(dx, dy) < slop) return true;
                    dragging = true;
                    layoutParams.x = startX + (int) dx;
                    layoutParams.y = startY + (int) dy;
                    try { windowManager.updateViewLayout(bubbleView, layoutParams); } catch (Throwable ignored) {}
                    return true;
                }

                case MotionEvent.ACTION_CANCEL:
                    // A gesture the system took over (a shade pull, a call) still ends with the
                    // bubble half-dragged; settle it rather than leaving it stranded mid-screen.
                    if (dragging) snapToEdge();
                    return true;

                case MotionEvent.ACTION_UP:
                    if (!dragging) {
                        openApp();
                        stopSelf();
                        return true;
                    }
                    snapToEdge();
                    return true;

                default:
                    return false;
            }
        }

        // ponytail: positions are absolute pixels, so a rotation can leave the bubble off-screen
        // until the next drag. A gym app is held in portrait; clamp x/y in onConfigurationChanged
        // if that ever stops being true.
        private void snapToEdge() {
            DisplayMetrics dm = getResources().getDisplayMetrics();
            int bubbleWidth = bubbleView.getWidth();
            int center = layoutParams.x + bubbleWidth / 2;
            boolean snapLeft = center < dm.widthPixels / 2;
            layoutParams.x = snapLeft ? 0 : dm.widthPixels - bubbleWidth;
            try { windowManager.updateViewLayout(bubbleView, layoutParams); } catch (Throwable ignored) {}
        }
    }
}

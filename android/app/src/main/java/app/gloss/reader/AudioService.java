package app.gloss.reader;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.ServiceInfo;
import android.graphics.Bitmap;
import android.graphics.drawable.Icon;
import android.media.AudioManager;
import android.media.MediaMetadata;
import android.media.session.MediaSession;
import android.media.session.PlaybackState;
import android.os.Build;
import android.os.Bundle;
import android.os.IBinder;
import android.os.PowerManager;
import android.view.KeyEvent;
import androidx.core.content.ContextCompat;

/**
 * Keeps Boss alive while it reads aloud, and gives the phone a real player: lock screen, notification
 * shade, headphone and car buttons. The audio itself plays in the web page; every button is passed back to it.
 *
 * All of this runs on the main thread. What to show is kept in the static fields, and the service draws it.
 */
public class AudioService extends Service {
    private static final String CHANNEL = "gloss-listen";
    private static final String CONTROL = "app.gloss.reader.CONTROL";
    private static final long LOCK_MS = 6 * 60 * 60 * 1000L;

    private static AudioService running;
    private static boolean wanted = false;
    private static String title = "Boss";
    private static String author = "";
    private static boolean playing = false;
    private static Bitmap art;

    private boolean shown = false;
    private boolean listening = false;
    private PowerManager.WakeLock lock;
    private MediaSession session;

    /** Headphones pulled out or Bluetooth gone: pause, so the book isn't read to the room. */
    private final BroadcastReceiver noisy = new BroadcastReceiver() {
        @Override
        public void onReceive(Context context, Intent intent) {
            if (playing) GlossAudioPlugin.control("pause");
        }
    };

    /** Show the player, or update it. Throws if Android won't let a background app start one. */
    static void show(Context c, String newTitle, String newAuthor, boolean isPlaying) {
        title = newTitle;
        author = newAuthor;
        playing = isPlaying;
        wanted = true;
        if (running != null) running.draw();
        else ContextCompat.startForegroundService(c, new Intent(c, AudioService.class));
    }

    static void setArt(Bitmap b) {
        art = b;
        if (running != null && running.shown) running.draw();
    }

    static void hide() {
        wanted = false;
        // Still starting: Android closes an app whose service stops before it has shown its notification,
        // so onStartCommand shows it first and then stops.
        if (running != null && running.shown) running.finish();
    }

    @Override
    public void onCreate() {
        super.onCreate();
        running = this;
        NotificationChannel ch = new NotificationChannel(CHANNEL, "Reading aloud", NotificationManager.IMPORTANCE_LOW);
        ch.setShowBadge(false);
        getSystemService(NotificationManager.class).createNotificationChannel(ch);
        session = new MediaSession(this, "Boss");
        session.setCallback(new Buttons());
        session.setActive(true);
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent != null && CONTROL.equals(intent.getAction())) {
            GlossAudioPlugin.control(intent.getStringExtra("action"));
            if (!wanted) finish();
            return START_NOT_STICKY;
        }
        draw();
        if (!wanted) finish();
        return START_NOT_STICKY;
    }

    private void draw() {
        session.setMetadata(new MediaMetadata.Builder()
                .putString(MediaMetadata.METADATA_KEY_TITLE, title)
                .putString(MediaMetadata.METADATA_KEY_ARTIST, author)
                .putBitmap(MediaMetadata.METADATA_KEY_ART, art)
                .build());
        session.setPlaybackState(new PlaybackState.Builder()
                .setActions(PlaybackState.ACTION_PLAY | PlaybackState.ACTION_PAUSE | PlaybackState.ACTION_PLAY_PAUSE
                        | PlaybackState.ACTION_STOP | PlaybackState.ACTION_REWIND | PlaybackState.ACTION_FAST_FORWARD)
                .addCustomAction("back", "Back 10 seconds", R.drawable.ic_back10)
                .addCustomAction("forward", "Forward 10 seconds", R.drawable.ic_forward10)
                .addCustomAction("stop", "Stop", R.drawable.ic_close)
                .setState(playing ? PlaybackState.STATE_PLAYING : PlaybackState.STATE_PAUSED, PlaybackState.PLAYBACK_POSITION_UNKNOWN, playing ? 1f : 0f)
                .build());

        PendingIntent open = PendingIntent.getActivity(this, 0, new Intent(this, MainActivity.class).setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP), PendingIntent.FLAG_IMMUTABLE);
        Notification.Builder n = new Notification.Builder(this, CHANNEL)
                .setSmallIcon(R.drawable.ic_mark)
                .setColor(getColor(R.color.cobalt))
                .setContentTitle(title)
                .setContentText(author.isEmpty() ? (playing ? "Reading aloud" : "Paused") : author)
                .setLargeIcon(art)
                .setContentIntent(open)
                .setDeleteIntent(button("stop", 4))
                .setOngoing(playing)
                .setShowWhen(false)
                .setVisibility(Notification.VISIBILITY_PUBLIC)
                .setCategory(Notification.CATEGORY_TRANSPORT)
                .setStyle(new Notification.MediaStyle().setMediaSession(session.getSessionToken()).setShowActionsInCompactView(0, 1, 2))
                .addAction(action(R.drawable.ic_back10, "Back 10 seconds", button("back", 1)))
                .addAction(action(playing ? R.drawable.ic_pause : R.drawable.ic_play, playing ? "Pause" : "Play", button("toggle", 2)))
                .addAction(action(R.drawable.ic_forward10, "Forward 10 seconds", button("forward", 3)))
                .addAction(action(R.drawable.ic_close, "Stop", button("stop", 4)));
        if (Build.VERSION.SDK_INT >= 31) n.setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE);
        if (Build.VERSION.SDK_INT >= 29) startForeground(1, n.build(), ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK);
        else startForeground(1, n.build());
        shown = true;

        if (playing && lock == null) {
            lock = getSystemService(PowerManager.class).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "boss:listen");
            lock.acquire(LOCK_MS);
        } else if (!playing) release();
        if (playing && !listening) {
            ContextCompat.registerReceiver(this, noisy, new IntentFilter(AudioManager.ACTION_AUDIO_BECOMING_NOISY), ContextCompat.RECEIVER_NOT_EXPORTED);
            listening = true;
        }
    }

    private Notification.Action action(int icon, String label, PendingIntent press) {
        return new Notification.Action.Builder(Icon.createWithResource(this, icon), label, press).build();
    }

    private PendingIntent button(String action, int code) {
        Intent i = new Intent(this, AudioService.class).setAction(CONTROL).putExtra("action", action);
        return PendingIntent.getService(this, code, i, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
    }

    private void release() {
        if (lock != null && lock.isHeld()) lock.release();
        lock = null;
    }

    private void finish() {
        shown = false;
        running = null; // A new start from here on gets a service of its own.
        stopForeground(STOP_FOREGROUND_REMOVE);
        stopSelf();
    }

    @Override
    public void onDestroy() {
        release();
        if (listening) unregisterReceiver(noisy);
        session.release();
        if (running == this) running = null;
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    /** Lock screen, headphones, watch and car. */
    private static class Buttons extends MediaSession.Callback {
        @Override
        public boolean onMediaButtonEvent(Intent intent) {
            KeyEvent e = intent.getParcelableExtra(Intent.EXTRA_KEY_EVENT);
            int key = e == null ? 0 : e.getKeyCode();
            boolean next = key == KeyEvent.KEYCODE_MEDIA_NEXT, back = key == KeyEvent.KEYCODE_MEDIA_PREVIOUS;
            if (!next && !back) return super.onMediaButtonEvent(intent);
            if (e.getAction() == KeyEvent.ACTION_DOWN) GlossAudioPlugin.control(next ? "forward" : "back");
            return true;
        }

        @Override
        public void onPlay() {
            GlossAudioPlugin.control("play");
        }

        @Override
        public void onPause() {
            GlossAudioPlugin.control("pause");
        }

        @Override
        public void onStop() {
            GlossAudioPlugin.control("stop");
        }

        @Override
        public void onRewind() {
            GlossAudioPlugin.control("back");
        }

        @Override
        public void onFastForward() {
            GlossAudioPlugin.control("forward");
        }

        @Override
        public void onCustomAction(String action, Bundle extras) {
            GlossAudioPlugin.control(action);
        }
    }
}

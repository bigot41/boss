package app.gloss.reader;

import android.Manifest;
import android.content.ActivityNotFoundException;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.database.Cursor;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.VibrationEffect;
import android.os.Vibrator;
import android.os.VibratorManager;
import android.provider.OpenableColumns;
import android.util.Base64;
import android.view.HapticFeedbackConstants;
import android.view.View;
import androidx.activity.result.ActivityResult;
import com.getcapacitor.FileUtils;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;

/**
 * What the web page can ask of the phone: the lock-screen player, taps you can feel, bar colours, saving a
 * file, and picking up what another app shared. (The name is older than all but the first; the site calls it.)
 */
@CapacitorPlugin(name = "GlossAudio")
public class GlossAudioPlugin extends Plugin {
    static GlossAudioPlugin current;
    /** A link or file another app handed over, until the page takes it. */
    private static JSObject shared;

    @Override
    public void load() {
        current = this;
    }

    /* ---------- the player ---------- */

    @PluginMethod
    public void start(PluginCall call) {
        String title = call.getString("title", "Boss");
        String author = call.getString("author", "");
        boolean playing = Boolean.TRUE.equals(call.getBoolean("playing", true));
        getActivity().runOnUiThread(() -> {
            askOnce();
            try {
                AudioService.show(getContext().getApplicationContext(), title, author, playing);
                call.resolve();
            } catch (RuntimeException e) {
                // Android refuses a new player from the background. The voice goes on; only its controls are missing.
                call.reject("not now", e);
            }
        });
    }

    /** The book's cover for the lock screen, as base64. None: no picture. */
    @PluginMethod
    public void art(PluginCall call) {
        String data = call.getString("data");
        Bitmap b = null;
        if (data != null) {
            byte[] raw = Base64.decode(data, Base64.DEFAULT);
            b = BitmapFactory.decodeByteArray(raw, 0, raw.length);
        }
        final Bitmap art = b;
        getActivity().runOnUiThread(() -> AudioService.setArt(art));
        call.resolve();
    }

    @PluginMethod
    public void stop(PluginCall call) {
        getActivity().runOnUiThread(AudioService::hide);
        call.resolve();
    }

    /** A button outside the app was pressed. */
    static void control(String action) {
        GlossAudioPlugin p = current;
        if (p != null) p.notifyListeners("control", new JSObject().put("action", action));
    }

    /** The player's notification needs a yes on Android 13+. Asked the first time something is played, once. */
    private void askOnce() {
        if (Build.VERSION.SDK_INT < 33 || getContext().checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED) return;
        SharedPreferences p = getContext().getSharedPreferences("asked", Context.MODE_PRIVATE);
        if (p.getBoolean("notifications", false)) return;
        p.edit().putBoolean("notifications", true).apply();
        getActivity().requestPermissions(new String[] { Manifest.permission.POST_NOTIFICATIONS }, 1);
    }

    /* ---------- looks ---------- */

    /** The page's theme changed: match the bars, and open in this colour next time. */
    @PluginMethod
    public void look(PluginCall call) {
        int color;
        try {
            color = Color.parseColor(call.getString("color", ""));
        } catch (IllegalArgumentException | StringIndexOutOfBoundsException e) {
            call.reject("bad colour");
            return;
        }
        boolean dark = Boolean.TRUE.equals(call.getBoolean("dark", false));
        boolean auto = Boolean.TRUE.equals(call.getBoolean("auto", true));
        getActivity().runOnUiThread(() -> ((MainActivity) getActivity()).setLook(color, dark, auto));
        call.resolve();
    }

    /* ---------- files out ---------- */

    /** A WebView can't download a file the page made, so Android asks where to put it: this phone or Drive. */
    @PluginMethod
    public void save(PluginCall call) {
        Intent pick = new Intent(Intent.ACTION_CREATE_DOCUMENT)
                .addCategory(Intent.CATEGORY_OPENABLE)
                .setType(call.getString("type", "application/octet-stream"))
                .putExtra(Intent.EXTRA_TITLE, call.getString("name", "boss.txt"));
        try {
            startActivityForResult(call, pick, "saveTo");
        } catch (ActivityNotFoundException e) {
            call.reject("nowhere to save", e);
        }
    }

    @ActivityCallback
    private void saveTo(PluginCall call, ActivityResult result) {
        Uri to = result.getData() == null ? null : result.getData().getData();
        if (call == null) return;
        if (to == null) {
            call.resolve(); // Changed their mind.
            return;
        }
        try (OutputStream out = getContext().getContentResolver().openOutputStream(to)) {
            out.write(Base64.decode(call.getString("data", ""), Base64.DEFAULT));
            call.resolve();
        } catch (Exception e) {
            call.reject("could not save", e);
        }
    }

    /* ---------- files and links in ---------- */

    @Override
    protected void handleOnNewIntent(Intent intent) {
        if (intent == null || (intent.getFlags() & Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) != 0) return;
        String action = intent.getAction();
        Uri uri = null;
        if (Intent.ACTION_SEND.equals(action)) {
            uri = intent.getParcelableExtra(Intent.EXTRA_STREAM);
            String text = intent.getStringExtra(Intent.EXTRA_TEXT);
            if (uri == null && text != null) hand(new JSObject().put("text", text));
        } else if (Intent.ACTION_VIEW.equals(action)) uri = intent.getData();
        else return;
        getActivity().setIntent(new Intent(Intent.ACTION_MAIN)); // Once: not again when the screen is rebuilt.
        // Only files other apps offer, never a path into this app's own.
        if (uri == null || !"content".equals(uri.getScheme()) || String.valueOf(uri.getAuthority()).startsWith(getContext().getPackageName())) return;
        final Uri from = uri;
        final String type = intent.getType() != null ? intent.getType() : getContext().getContentResolver().getType(from);
        new Thread(() -> copyIn(from, type)).start();
    }

    private void copyIn(Uri from, String type) {
        String name = "book";
        try (Cursor c = getContext().getContentResolver().query(from, new String[] { OpenableColumns.DISPLAY_NAME }, null, null, null)) {
            if (c != null && c.moveToFirst() && c.getString(0) != null) name = c.getString(0);
        } catch (RuntimeException ignored) {}
        try {
            // The page reads it by this plain name; the real one goes along beside it.
            File f = new File(fresh("shared"), "file-" + System.currentTimeMillis());
            try (InputStream in = getContext().getContentResolver().openInputStream(from); OutputStream out = new FileOutputStream(f)) {
                byte[] buf = new byte[1 << 16];
                for (int n; (n = in.read(buf)) > 0; ) out.write(buf, 0, n);
            }
            hand(new JSObject().put("name", name).put("type", type == null ? "" : type)
                    .put("url", FileUtils.getPortablePath(getContext(), bridge.getLocalUrl(), Uri.fromFile(f))));
        } catch (Exception e) {
            hand(new JSObject().put("error", "Couldn't open " + name + "."));
        }
    }

    private void hand(JSObject what) {
        synchronized (GlossAudioPlugin.class) {
            shared = what;
        }
        notifyListeners("shared", new JSObject());
    }

    /** What was shared, once. Empty when there is nothing. */
    @PluginMethod
    public void takeShared(PluginCall call) {
        JSObject s;
        synchronized (GlossAudioPlugin.class) {
            s = shared;
            shared = null;
        }
        call.resolve(s == null ? new JSObject() : s);
    }

    /** An empty folder in the cache: each hand-over replaces the last one. */
    private File fresh(String name) {
        File dir = new File(getContext().getCacheDir(), name);
        File[] old = dir.listFiles();
        if (old != null) for (File f : old) f.delete();
        dir.mkdirs();
        return dir;
    }

    /* ---------- taps you can feel ---------- */

    /** Tactile tick feedback for sleep-timer slider stops ("tick" | "major" | "confirm"). */
    @PluginMethod
    public void haptic(PluginCall call) {
        final String kind = call.getString("kind", "tick");
        getActivity().runOnUiThread(() -> {
            View v = bridge != null ? bridge.getWebView() : null;
            if (v == null || !v.performHapticFeedback(feel(kind))) buzz(kind);
        });
        call.resolve();
    }

    private static int feel(String kind) {
        boolean major = "major".equals(kind);
        if (Build.VERSION.SDK_INT < 34) return major ? HapticFeedbackConstants.CONTEXT_CLICK : HapticFeedbackConstants.CLOCK_TICK;
        if ("confirm".equals(kind)) return HapticFeedbackConstants.CONFIRM;
        return major ? HapticFeedbackConstants.SEGMENT_TICK : HapticFeedbackConstants.SEGMENT_FREQUENT_TICK;
    }

    private void buzz(String kind) {
        Vibrator vib = Build.VERSION.SDK_INT >= 31
                ? getContext().getSystemService(VibratorManager.class).getDefaultVibrator()
                : getContext().getSystemService(Vibrator.class);
        if (vib == null || !vib.hasVibrator()) return;
        boolean confirm = "confirm".equals(kind), major = "major".equals(kind);
        vib.vibrate(VibrationEffect.createOneShot(confirm ? 16 : major ? 12 : 7, confirm ? 140 : major ? 110 : 75));
    }

    @Override
    protected void handleOnDestroy() {
        AudioService.hide();
        if (current == this) current = null;
    }
}

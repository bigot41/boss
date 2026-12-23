package app.gloss.reader;

import android.content.SharedPreferences;
import android.content.res.Configuration;
import android.graphics.Color;
import android.os.Build;
import android.os.Bundle;
import android.os.SystemClock;
import android.view.Window;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebView;
import androidx.activity.EdgeToEdge;
import androidx.activity.OnBackPressedCallback;
import androidx.core.splashscreen.SplashScreen;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.WebViewListener;

/** The one screen: the live site in a WebView, dressed so it opens and behaves like an app of its own. */
public class MainActivity extends BridgeActivity {
    /** The splash never outstays this, even if the page can't be reached. */
    private static final long SPLASH_MS = 4000;
    private boolean drawn = false;

    @Override
    public void onCreate(Bundle savedInstanceState) {
        SplashScreen splash = SplashScreen.installSplashScreen(this);
        final long until = SystemClock.uptimeMillis() + SPLASH_MS;
        splash.setKeepOnScreenCondition(() -> !drawn && SystemClock.uptimeMillis() < until);
        registerPlugin(GlossAudioPlugin.class);
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
        if (Build.VERSION.SDK_INT >= 29) getWindow().setNavigationBarContrastEnforced(false);
        if (getBridge() == null) return; // No usable WebView on this phone: Capacitor shows its own message.

        getBridge().addWebViewListener(new WebViewListener() {
            @Override
            public void onPageCommitVisible(WebView view, String url) {
                drawn = true;
            }

            /** Android took the page's memory back: build the screen again instead of closing the app. */
            @Override
            public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
                AudioService.hide();
                recreate();
                return true;
            }
        });
        // After Capacitor's own bar colours, which it posts to this same queue.
        getWindow().getDecorView().post(this::applyLook);

        // Back closes what is open on the page first, then goes back a page; on the first page it leaves the app running.
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                WebView w = getBridge().getWebView();
                w.evaluateJavascript("!!(window.bossBack && window.bossBack())", (closed) -> {
                    if ("true".equals(closed)) return;
                    if (w.canGoBack()) w.goBack();
                    else moveTaskToBack(true);
                });
            }
        });
    }

    @Override
    public void onConfigurationChanged(Configuration newConfig) {
        super.onConfigurationChanged(newConfig);
        applyLook();
    }

    /** Remember the reader's theme, so the next launch starts in its colour. */
    void setLook(int color, boolean dark, boolean auto) {
        look().edit().putInt("color", color).putBoolean("dark", dark).putBoolean("auto", auto).apply();
        if (Build.VERSION.SDK_INT >= 31) {
            getSplashScreen().setSplashScreenTheme(auto ? R.style.AppTheme_NoActionBarLaunch : dark ? R.style.Launch_Dark : R.style.Launch_Light);
        }
        applyLook();
    }

    private SharedPreferences look() {
        return getSharedPreferences("look", MODE_PRIVATE);
    }

    private void applyLook() {
        if (getBridge() == null) return;
        SharedPreferences p = look();
        boolean night = (getResources().getConfiguration().uiMode & Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES;
        // On "match the phone", a change of day and night while Boss was closed beats what was saved.
        boolean stale = !p.contains("color") || (p.getBoolean("auto", true) && p.getBoolean("dark", night) != night);
        int color = stale ? getColor(R.color.launch) : p.getInt("color", Color.BLACK);
        boolean dark = stale ? night : p.getBoolean("dark", night);
        Window w = getWindow();
        w.getDecorView().setBackgroundColor(color);
        getBridge().getWebView().setBackgroundColor(color);
        WindowInsetsControllerCompat bars = WindowCompat.getInsetsController(w, w.getDecorView());
        bars.setAppearanceLightStatusBars(!dark);
        bars.setAppearanceLightNavigationBars(!dark);
    }
}

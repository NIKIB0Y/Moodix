package app.moodix;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.util.Log;
import android.view.View;
import android.view.Window;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.view.WindowManager;
import android.webkit.ConsoleMessage;
import android.webkit.CookieManager;
import android.webkit.PermissionRequest;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebStorage;
import android.webkit.WebView;
import android.window.OnBackInvokedDispatcher;

import androidx.annotation.NonNull;
import androidx.webkit.JavaScriptReplyProxy;
import androidx.webkit.ProxyConfig;
import androidx.webkit.ProxyController;
import androidx.webkit.WebMessageCompat;
import androidx.webkit.WebSettingsCompat;
import androidx.webkit.WebViewAssetLoader;
import androidx.webkit.WebViewClientCompat;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;

import org.json.JSONObject;

import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.security.SecureRandom;
import java.util.Collections;
import java.util.HashMap;
import java.util.Map;

/**
 * The one screen: a WebView showing the app's own UI (the same as on the desktop), locked down so
 * it can't reach the network at all. All networking happens in the backend (see Backend.java).
 */
public final class MainActivity extends Activity implements Backend.Listener {
    private static final String TAG = "Moodix";
    /** The UI's origin. WebViewAssetLoader answers it from the APK; nothing ever goes to the network. */
    static final String HOST = "appassets.androidplatform.net";
    static final String ORIGIN = "https://" + HOST;
    private static final String START = ORIGIN + "/index.html";
    private static final int REQ_SAVE = 1, REQ_OPEN = 2, REQ_FILES = 3;

    private Backend backend;
    private WebView web;
    private android.widget.FrameLayout root;
    private JavaScriptReplyProxy ui;
    private WebViewAssetLoader assets;
    private final Map<Integer, Long> pendingHost = new HashMap<>();
    private String saveFrom;
    private ValueCallback<Uri[]> filesCallback;
    private boolean darkUi;

    @SuppressLint("SetJavaScriptEnabled")
    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        backend = ((MoodixApp) getApplication()).backend();

        if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
            fail("Moodix needs a newer Android System WebView. Update it in the Play Store and open Moodix again.");
            return;
        }

        Window w = getWindow();
        // Balances shouldn't show in the recent-apps preview.
        if (Build.VERSION.SDK_INT >= 33) setRecentsScreenshotEnabled(false);
        if (Build.VERSION.SDK_INT >= 30) w.setDecorFitsSystemWindows(false);
        else w.getDecorView().setSystemUiVisibility(View.SYSTEM_UI_FLAG_LAYOUT_STABLE | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION);
        w.setStatusBarColor(Color.TRANSPARENT);
        w.setNavigationBarColor(Color.TRANSPARENT);

        // A dead proxy for the WebView, like the desktop app's: if anything ever slipped past the
        // request filter below, it would go nowhere. (Ports below 1024 can't be taken by other apps.)
        if (WebViewFeature.isFeatureSupported(WebViewFeature.PROXY_OVERRIDE)) {
            ProxyController.getInstance().setProxyOverride(
                new ProxyConfig.Builder().addProxyRule("http://127.0.0.1:9").build(), Runnable::run, () -> { });
        }
        // Test builds only. Explicitly off otherwise: developer builds of Android make every WebView debuggable.
        WebView.setWebContentsDebuggingEnabled(BuildConfig.DEBUG);

        assets = new WebViewAssetLoader.Builder()
            .setDomain(HOST)
            .addPathHandler("/", new WwwHandler(this))
            .build();

        web = new PrivateWebView(this);
        web.setBackgroundColor(Color.TRANSPARENT);
        root = new android.widget.FrameLayout(this);
        root.addView(web, new android.widget.FrameLayout.LayoutParams(-1, -1));
        setContentView(root);
        lockDown(web);

        // The UI's only way out: messages to this activity, accepted from the app's own origin only.
        WebViewCompat.addWebMessageListener(web, "moodixAndroid", Collections.singleton(ORIGIN), this::onUiMessage);

        web.setWebViewClient(new WebViewClientCompat() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest req) {
                Uri u = req.getUrl();
                if ("https".equals(u.getScheme()) && HOST.equals(u.getHost())) {
                    WebResourceResponse r = assets.shouldInterceptRequest(u);
                    if (r != null) return r;
                }
                Log.w(TAG, "blocked a request from the UI");
                return blocked();
            }

            @Override
            public boolean shouldOverrideUrlLoading(@NonNull WebView view, @NonNull WebResourceRequest req) {
                Uri u = req.getUrl();
                if ("https".equals(u.getScheme()) && HOST.equals(u.getHost())) return false;
                // Like the desktop app: a link opens in the browser only while Tor is off.
                if ("https".equals(u.getScheme()) && backend.torOff && req.hasGesture()) {
                    try { startActivity(new Intent(Intent.ACTION_VIEW, u).addCategory(Intent.CATEGORY_BROWSABLE)); }
                    catch (ActivityNotFoundException ignored) { }
                }
                return true;
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                if (lastInsetsJs != null) view.evaluateJavascript(lastInsetsJs, null);
            }

            @Override
            public boolean onRenderProcessGone(WebView view, android.webkit.RenderProcessGoneDetail detail) {
                // The page crashed or was reclaimed: start the screen over (the backend keeps running).
                recreate();
                return true;
            }
        });

        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onPermissionRequest(PermissionRequest request) { request.deny(); }

            @Override
            public boolean onConsoleMessage(ConsoleMessage m) {
                if (BuildConfig.DEBUG) Log.d(TAG, "ui: " + m.message());
                return true;
            }

            // Importing a Garmin export: the picked file is read by the UI itself, on the phone.
            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> cb, FileChooserParams params) {
                if (filesCallback != null) filesCallback.onReceiveValue(null);
                filesCallback = cb;
                Intent i = new Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType("*/*");
                if (params.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE) i.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
                try {
                    startActivityForResult(i, REQ_FILES);
                } catch (ActivityNotFoundException e) {
                    filesCallback = null;
                    return false;
                }
                return true;
            }
        });

        if (Build.VERSION.SDK_INT >= 33) {
            getOnBackInvokedDispatcher().registerOnBackInvokedCallback(OnBackInvokedDispatcher.PRIORITY_DEFAULT, this::back);
        }
        root.setOnApplyWindowInsetsListener((v, insets) -> { applyInsets(insets); return insets; });

        backend.setListener(this);
        web.loadUrl(START);
    }

    /** Everything the WebView could keep or reach, switched off. */
    private void lockDown(WebView v) {
        WebSettings s = v.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(false); // the UI keeps nothing in web storage
        s.setDatabaseEnabled(false);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setGeolocationEnabled(false);
        s.setSupportMultipleWindows(false);
        s.setJavaScriptCanOpenWindowsAutomatically(false);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        s.setCacheMode(WebSettings.LOAD_NO_CACHE);
        s.setSafeBrowsingEnabled(false);
        s.setMediaPlaybackRequiresUserGesture(true);
        if (WebViewFeature.isFeatureSupported(WebViewFeature.ALGORITHMIC_DARKENING)) WebSettingsCompat.setAlgorithmicDarkeningAllowed(s, false);
        CookieManager.getInstance().setAcceptCookie(false);
        CookieManager.getInstance().setAcceptThirdPartyCookies(v, false);
        CookieManager.getInstance().removeAllCookies(null);
        WebStorage.getInstance().deleteAllData();
        v.clearCache(true);
        v.setImportantForAutofill(View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS);
    }

    private static WebResourceResponse blocked() {
        WebResourceResponse r = new WebResourceResponse("text/plain", "utf-8", new ByteArrayInputStream(new byte[0]));
        r.setStatusCodeAndReasonPhrase(403, "Blocked");
        return r;
    }

    /* -------------------------------------------------------------- UI → app → backend */

    private void onUiMessage(@NonNull WebView view, @NonNull WebMessageCompat msg, @NonNull Uri origin, boolean mainFrame, @NonNull JavaScriptReplyProxy reply) {
        if (!mainFrame || !ORIGIN.equals(origin.toString().replaceAll("/$", ""))) return;
        ui = reply;
        String data = msg.getData();
        if (data == null || data.length() > 64 * 1024 * 1024) return;
        JSONObject m;
        try { m = new JSONObject(data); } catch (Exception e) { return; }
        if ("ui".equals(m.optString("t"))) { setDarkUi("dark".equals(m.optString("theme"))); return; }
        String line = Bridge.checkCall(m);
        if (line != null) backend.send(line);
        else if (m.has("id")) toUi(Bridge.errorResult(m.optLong("id"), "Unknown call " + m.optString("ch")));
    }

    /** Backend → UI (any thread). */
    @Override
    public void toUi(String line) {
        runOnUiThread(() -> { if (ui != null && !isFinishing()) ui.postMessage(line); });
    }

    @Override
    public void restarted() {
        runOnUiThread(() -> { if (ui != null) ui.postMessage("{\"t\":\"backend-restarted\"}"); else if (web != null) web.reload(); });
    }

    /** File pickers and reloads the backend asks for. Main thread. */
    @Override
    public void hostRequest(String line) {
        try {
            JSONObject m = new JSONObject(line);
            String op = m.optString("op");
            if ("reload".equals(op)) { ui = null; web.reload(); return; }
            long id = m.getLong("id");
            if ("save-backup".equals(op)) {
                JSONObject a = m.getJSONObject("args");
                saveFrom = a.getString("file");
                pendingHost.put(REQ_SAVE, id);
                Intent i = new Intent(Intent.ACTION_CREATE_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
                    .setType("application/octet-stream").putExtra(Intent.EXTRA_TITLE, a.getString("name"));
                startActivityForResult(i, REQ_SAVE);
            } else if ("pick-backup".equals(op)) {
                pendingHost.put(REQ_OPEN, id);
                Intent i = new Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType("*/*");
                startActivityForResult(i, REQ_OPEN);
            } else {
                backend.send(Bridge.cancelReply(line));
            }
        } catch (Exception e) {
            Log.w(TAG, "host request failed: " + e.getMessage());
            if (line.contains("\"id\":")) backend.send(Bridge.cancelReply(line));
        }
    }

    @Override
    protected void onActivityResult(int req, int result, Intent data) {
        super.onActivityResult(req, result, data);
        if (req == REQ_FILES) {
            Uri[] picked = null;
            if (result == RESULT_OK && data != null) {
                android.content.ClipData clip = data.getClipData();
                if (clip != null) {
                    picked = new Uri[clip.getItemCount()];
                    for (int i = 0; i < picked.length; i++) picked[i] = clip.getItemAt(i).getUri();
                } else if (data.getData() != null) {
                    picked = new Uri[] { data.getData() };
                }
            }
            if (filesCallback != null) filesCallback.onReceiveValue(picked);
            filesCallback = null;
            return;
        }
        Long id = pendingHost.remove(req);
        if (id == null) return;
        Uri uri = result == RESULT_OK && data != null ? data.getData() : null;
        new Thread(() -> {
            Object value;
            if (req == REQ_SAVE) value = uri != null && copy(new File(saveFrom), uri);
            else value = uri != null ? copyIn(uri) : null;
            backend.send(Bridge.reply(id, value));
        }, "moodix-file").start();
    }

    /** Vault file → the place the user picked. */
    private boolean copy(File from, Uri to) {
        try (InputStream in = new FileInputStream(from); OutputStream out = getContentResolver().openOutputStream(to, "wt")) {
            if (out == null) return false;
            pump(in, out, Long.MAX_VALUE);
            return true;
        } catch (IOException e) {
            Log.w(TAG, "couldn't save the backup");
            return false;
        }
    }

    /** The picked backup → a private temporary copy the backend can read (and deletes after). */
    private String copyIn(Uri from) {
        byte[] r = new byte[8];
        new SecureRandom().nextBytes(r);
        File f = new File(getCacheDir(), "restore-" + Long.toHexString(java.nio.ByteBuffer.wrap(r).getLong()) + ".mdxvault");
        try (InputStream in = getContentResolver().openInputStream(from); OutputStream out = new FileOutputStream(f)) {
            if (in == null) return null;
            pump(in, out, 256L * 1024 * 1024); // a vault is far smaller; refuse anything absurd
            return f.getPath();
        } catch (IOException e) {
            Log.w(TAG, "couldn't read the backup");
            //noinspection ResultOfMethodCallIgnored
            f.delete();
            return null;
        }
    }

    private static void pump(InputStream in, OutputStream out, long max) throws IOException {
        byte[] buf = new byte[1 << 16];
        long total = 0;
        int n;
        while ((n = in.read(buf)) > 0) {
            total += n;
            if (total > max) throw new IOException("too large");
            out.write(buf, 0, n);
        }
    }

    /* -------------------------------------------------------------- screen */

    /**
     * Edge to edge: the UI draws under the status and navigation bars and pads itself by these
     * (CSS variables). The keyboard instead shrinks the WebView, so a focused field stays visible.
     */
    private void applyInsets(WindowInsets insets) {
        float d = getResources().getDisplayMetrics().density;
        int top, bottom, left, right, ime;
        if (Build.VERSION.SDK_INT >= 30) {
            android.graphics.Insets b = insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout());
            android.graphics.Insets k = insets.getInsets(WindowInsets.Type.ime());
            top = b.top; bottom = b.bottom; left = b.left; right = b.right; ime = k.bottom;
        } else {
            top = insets.getSystemWindowInsetTop(); bottom = insets.getStableInsetBottom();
            left = insets.getSystemWindowInsetLeft(); right = insets.getSystemWindowInsetRight();
            ime = insets.getSystemWindowInsetBottom() > bottom ? insets.getSystemWindowInsetBottom() : 0;
        }
        android.widget.FrameLayout.LayoutParams lp = (android.widget.FrameLayout.LayoutParams) web.getLayoutParams();
        if (lp.bottomMargin != ime) { lp.bottomMargin = ime; web.setLayoutParams(lp); }
        String js = String.format(java.util.Locale.ROOT,
            "(function(s){s.setProperty('--safe-top','%.1fpx');s.setProperty('--safe-bottom','%.1fpx');s.setProperty('--safe-left','%.1fpx');s.setProperty('--safe-right','%.1fpx');})(document.documentElement.style)",
            top / d, ime > 0 ? 0f : bottom / d, left / d, right / d);
        web.evaluateJavascript(js, null);
        lastInsetsJs = js;
    }
    private String lastInsetsJs;

    /** Status and navigation bar icons follow the UI's theme (it can differ from the phone's). */
    private void setDarkUi(boolean dark) {
        darkUi = dark;
        Window w = getWindow();
        w.getDecorView().setBackgroundColor(dark ? Color.BLACK : Color.WHITE);
        if (Build.VERSION.SDK_INT >= 30) {
            WindowInsetsController c = w.getInsetsController();
            if (c != null) {
                int light = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS;
                c.setSystemBarsAppearance(dark ? 0 : light, light);
            }
        } else {
            View v = w.getDecorView();
            int f = v.getSystemUiVisibility();
            f = dark ? f & ~View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR : f | View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR;
            v.setSystemUiVisibility(f);
        }
        // The page re-applies the insets after each load.
        if (lastInsetsJs != null) web.evaluateJavascript(lastInsetsJs, null);
    }

    /** Back closes an open sheet or menu first, then goes to the previous screen, then leaves. */
    private void back() {
        if (web == null) { moveTaskToBack(true); return; }
        web.evaluateJavascript("(function(){if(!document.querySelector('.mx-sheet-layer.is-open,.mx-tabmenu:not([hidden])'))return false;"
            + "dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'}));return true})()", handled -> {
            if ("true".equals(handled)) return;
            if (web != null && web.canGoBack()) web.goBack();
            else moveTaskToBack(true); // keep the app (and the unlocked vault) as it is
        });
    }

    @SuppressWarnings("deprecation")
    @Override
    public void onBackPressed() {
        back();
    }

    @Override
    protected void onPause() {
        super.onPause();
        // Older Androids have no "no preview" switch: hide the content while in the app switcher.
        if (Build.VERSION.SDK_INT < 33) getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (Build.VERSION.SDK_INT < 33) getWindow().clearFlags(WindowManager.LayoutParams.FLAG_SECURE);
        // Android may have stopped Tor while the app was in the background.
        if (backend != null) backend.send("{\"t\":\"host-event\",\"name\":\"resume\"}");
    }

    @Override
    protected void onDestroy() {
        if (backend != null) backend.setListener(null);
        for (long id : pendingHost.values()) backend.send(Bridge.reply(id, null));
        pendingHost.clear();
        if (web != null) {
            web.destroy();
            web = null;
        }
        ui = null;
        super.onDestroy();
    }

    private void fail(String message) {
        android.widget.TextView t = new android.widget.TextView(this);
        t.setText(message);
        t.setPadding(48, 160, 48, 48);
        t.setTextSize(17);
        setContentView(t);
    }

    /** Keyboards mustn't learn what's typed here (passwords, wallet addresses, notes). */
    static final class PrivateWebView extends WebView {
        PrivateWebView(android.content.Context c) { super(c); }

        @Override
        public android.view.inputmethod.InputConnection onCreateInputConnection(android.view.inputmethod.EditorInfo out) {
            android.view.inputmethod.InputConnection ic = super.onCreateInputConnection(out);
            out.imeOptions |= android.view.inputmethod.EditorInfo.IME_FLAG_NO_PERSONALIZED_LEARNING;
            return ic;
        }
    }

    /** Serves the built UI (assets/www) and nothing else from the APK. */
    static final class WwwHandler implements WebViewAssetLoader.PathHandler {
        private final android.content.Context ctx;
        private static final Map<String, String> TYPES = new HashMap<>();
        static {
            TYPES.put("html", "text/html"); TYPES.put("js", "text/javascript"); TYPES.put("css", "text/css");
            TYPES.put("woff2", "font/woff2"); TYPES.put("woff", "font/woff"); TYPES.put("png", "image/png");
            TYPES.put("svg", "image/svg+xml"); TYPES.put("json", "application/json"); TYPES.put("ico", "image/x-icon");
        }
        WwwHandler(android.content.Context ctx) { this.ctx = ctx; }

        @Override
        public WebResourceResponse handle(@NonNull String path) {
            String p = path.isEmpty() ? "index.html" : path;
            if (p.contains("..")) return null;
            String ext = p.substring(p.lastIndexOf('.') + 1).toLowerCase(java.util.Locale.ROOT);
            String type = TYPES.get(ext);
            if (type == null) return null;
            try {
                InputStream in = ctx.getAssets().open("www/" + p);
                WebResourceResponse r = new WebResourceResponse(type, type.startsWith("text/") || type.endsWith("json") || type.endsWith("xml") ? "utf-8" : null, in);
                Map<String, String> h = new HashMap<>();
                h.put("Cache-Control", "no-store");
                h.put("X-Content-Type-Options", "nosniff");
                r.setResponseHeaders(Collections.unmodifiableMap(h));
                return r;
            } catch (IOException e) {
                return null;
            }
        }
    }
}

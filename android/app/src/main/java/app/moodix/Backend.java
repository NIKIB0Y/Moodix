package app.moodix;

import android.content.Context;
import android.content.pm.PackageInfo;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.util.Log;

import java.io.BufferedReader;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.io.OutputStreamWriter;
import java.io.Writer;
import java.nio.charset.StandardCharsets;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;

/**
 * Runs the Moodix backend — the same code as the desktop app's main process — in the app's own
 * Node (libnode.so) as a child process, and carries newline-delimited JSON messages to and from
 * it over stdin/stdout (see src/main/android.ts for the protocol). Pipes rather than a local
 * port, so no other app on the phone can talk to the backend.
 */
final class Backend {
    interface Listener {
        /** A line for the UI ("result" or "event"), passed on unchanged. */
        void toUi(String line);
        /** A request the app has to handle itself (file pickers, reload). Called on the main thread. */
        void hostRequest(String line);
        /** The backend process was restarted after it stopped unexpectedly. */
        void restarted();
    }

    private static final String TAG = "MoodixBackend";
    private final Context ctx;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final ExecutorService writer = Executors.newSingleThreadExecutor();
    private volatile Listener listener;
    private Process proc;
    private Writer stdin;
    private volatile boolean stopping;
    private int restarts;
    /** Tor mode as last reported by the backend; links may only open outside the app when it's off. */
    volatile boolean torOff;

    Backend(Context ctx) { this.ctx = ctx.getApplicationContext(); }

    void setListener(Listener l) { listener = l; }

    synchronized void start() {
        if (proc != null) return;
        stopping = false;
        try {
            String libs = ctx.getApplicationInfo().nativeLibraryDir;
            File node = new File(libs, "libnode.so");
            File tor = new File(libs, "libtor.so");
            File script = installScript();
            File userData = new File(ctx.getFilesDir(), "moodix");
            ProcessBuilder pb = new ProcessBuilder(node.getPath(), script.getPath());
            Map<String, String> env = pb.environment();
            env.clear(); // only what the backend needs: no class paths, sockets or storage paths
            for (Map.Entry<String, String> e : System.getenv().entrySet()) {
                // Android's own roots, which the C library needs to find time zone data
                if (e.getKey().startsWith("ANDROID_")) env.put(e.getKey(), e.getValue());
            }
            env.put("TZ", java.util.TimeZone.getDefault().getID()); // health days follow the phone's time zone
            env.put("PATH", "/system/bin");
            env.put("HOME", ctx.getFilesDir().getPath());
            env.put("TMPDIR", ctx.getCacheDir().getPath());
            env.put("MOODIX_USER_DATA", userData.getPath());
            if (tor.exists()) env.put("MOODIX_TOR_BIN", tor.getPath());
            pb.directory(ctx.getFilesDir());
            proc = pb.start();
            stdin = new OutputStreamWriter(proc.getOutputStream(), StandardCharsets.UTF_8);
            Process p = proc;
            new Thread(() -> readOut(p), "moodix-backend-out").start();
            new Thread(() -> readErr(p), "moodix-backend-err").start();
            new Thread(() -> watch(p), "moodix-backend-watch").start();
        } catch (IOException e) {
            Log.e(TAG, "couldn't start the backend", e);
            proc = null;
        }
    }

    /** Sends one message line to the backend (never on the caller's thread: pipes can block). */
    void send(String line) {
        writer.execute(() -> {
            Writer w;
            synchronized (this) { w = stdin; }
            if (w == null) return;
            try {
                w.write(line);
                w.write('\n');
                w.flush();
            } catch (IOException e) {
                Log.w(TAG, "backend pipe closed");
            }
        });
    }

    /** Closes the pipe: the backend saves, locks the vault and exits. */
    void stop() {
        stopping = true;
        Process p;
        Writer w;
        synchronized (this) { p = proc; w = stdin; proc = null; stdin = null; }
        if (p == null) return;
        writer.execute(() -> {
            try { if (w != null) w.close(); } catch (IOException ignored) { }
            try {
                if (!p.waitFor(6, TimeUnit.SECONDS)) p.destroy();
            } catch (InterruptedException e) {
                p.destroy();
            }
        });
    }

    private void readOut(Process p) {
        try (BufferedReader r = new BufferedReader(new InputStreamReader(p.getInputStream(), StandardCharsets.UTF_8), 1 << 16)) {
            String line;
            while ((line = r.readLine()) != null) route(line);
        } catch (IOException ignored) { }
    }

    /** Results and events go to the UI as they are; host requests are for the app. */
    private void route(String line) {
        Listener l = listener;
        if (line.startsWith("{\"t\":\"result\"")) {
            if (l != null) l.toUi(line);
        } else if (line.startsWith("{\"t\":\"event\"")) {
            // Tor is off only when the vault is open and connecting directly (locked counts as on).
            if (line.startsWith("{\"t\":\"event\",\"ch\":\"net\"")) torOff = line.contains("\"state\":\"direct\"");
            if (l != null) l.toUi(line);
        } else if (line.startsWith("{\"t\":\"host\"")) {
            main.post(() -> {
                Listener cur = listener;
                if (cur != null) cur.hostRequest(line);
                else if (line.contains("\"id\":")) send(Bridge.cancelReply(line));
            });
        } else if (line.startsWith("{\"t\":\"ready\"")) {
            restarts = 0;
        }
    }

    private void readErr(Process p) {
        try (BufferedReader r = new BufferedReader(new InputStreamReader(p.getErrorStream(), StandardCharsets.UTF_8))) {
            String line;
            while ((line = r.readLine()) != null) {
                // The backend logs errors only; cap the length so nothing large ever reaches the log.
                Log.w(TAG, line.length() > 300 ? line.substring(0, 300) + "…" : line);
            }
        } catch (IOException ignored) { }
    }

    private void watch(Process p) {
        int code;
        try { code = p.waitFor(); } catch (InterruptedException e) { return; }
        synchronized (this) { if (proc == p) { proc = null; stdin = null; } }
        if (stopping) return;
        Log.w(TAG, "backend exited with " + code);
        if (++restarts > 5) return; // something is badly wrong; don't spin
        main.postDelayed(() -> {
            if (stopping) return;
            start();
            Listener l = listener;
            if (l != null) l.restarted();
        }, 800L * restarts);
    }

    /** Copies the backend bundle out of the APK, once per installed version. */
    private File installScript() throws IOException {
        File dir = new File(ctx.getNoBackupFilesDir(), "backend");
        File out = new File(dir, "backend.cjs");
        File stamp = new File(dir, "version");
        String version = installedVersion();
        if (out.exists() && stamp.exists() && version.equals(readSmall(stamp))) return out;
        if (!dir.isDirectory() && !dir.mkdirs()) throw new IOException("can't create " + dir);
        File tmp = new File(dir, "backend.cjs.tmp");
        try (InputStream in = ctx.getAssets().open("backend/backend.cjs"); OutputStream os = new FileOutputStream(tmp)) {
            byte[] buf = new byte[1 << 16];
            int n;
            while ((n = in.read(buf)) > 0) os.write(buf, 0, n);
        }
        if (!tmp.renameTo(out)) throw new IOException("can't install the backend");
        try (OutputStream os = new FileOutputStream(stamp)) { os.write(version.getBytes(StandardCharsets.UTF_8)); }
        return out;
    }

    private String installedVersion() {
        try {
            PackageInfo pi = ctx.getPackageManager().getPackageInfo(ctx.getPackageName(), 0);
            long code = Build.VERSION.SDK_INT >= 28 ? pi.getLongVersionCode() : pi.versionCode;
            return code + ":" + pi.lastUpdateTime;
        } catch (Exception e) {
            return "unknown:" + System.currentTimeMillis();
        }
    }

    private static String readSmall(File f) {
        try (InputStream in = new java.io.FileInputStream(f)) {
            byte[] b = new byte[256];
            int n = in.read(b);
            return n > 0 ? new String(b, 0, n, StandardCharsets.UTF_8) : "";
        } catch (IOException e) {
            return "";
        }
    }
}

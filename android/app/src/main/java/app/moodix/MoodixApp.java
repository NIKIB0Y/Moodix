package app.moodix;

import android.app.Application;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;

/**
 * Keeps the backend running for as long as the app's process lives, so turning the phone or
 * reopening the screen doesn't restart it (and lock the vault).
 */
public final class MoodixApp extends Application {
    private Backend backend;

    @Override
    public void onCreate() {
        super.onCreate();
        backend = new Backend(this);
        backend.start();
        // "Lock when the screen turns off" (a setting in the app) needs to hear about it.
        BroadcastReceiver screenOff = new BroadcastReceiver() {
            @Override
            public void onReceive(Context c, Intent i) {
                if (Intent.ACTION_SCREEN_OFF.equals(i.getAction())) backend.send("{\"t\":\"host-event\",\"name\":\"screen-off\"}");
            }
        };
        IntentFilter f = new IntentFilter(Intent.ACTION_SCREEN_OFF);
        // Only the system sends this; nothing else may reach the receiver.
        if (android.os.Build.VERSION.SDK_INT >= 33) registerReceiver(screenOff, f, Context.RECEIVER_NOT_EXPORTED);
        else registerReceiver(screenOff, f);
    }

    Backend backend() { return backend; }
}

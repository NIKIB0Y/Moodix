package app.moodix;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.util.Arrays;
import java.util.HashSet;
import java.util.Set;

/** Checks what the UI may send, and builds the app's own replies to the backend. */
final class Bridge {
    private Bridge() { }

    /** The calls the UI may make: the desktop preload's list, minus window controls. */
    static final Set<String> CALLS = new HashSet<>(Arrays.asList(
        "vault:status", "vault:create", "vault:unlock", "vault:lock", "vault:change-password", "vault:erase", "vault:export", "vault:restore",
        "data:get", "data:settings", "data:checkin", "data:add-health", "data:demo", "data:onboarded",
        "accounts:add", "accounts:update", "accounts:remove",
        "garmin:connect", "garmin:mfa", "garmin:cancel-mfa", "garmin:disconnect",
        "sync:now", "net:retry", "net:test", "net:new-identity", "net:violations", "activity"));

    /** Returns the line to pass to the backend, or null if the UI's message isn't a valid call. */
    static String checkCall(JSONObject m) {
        try {
            if (!"call".equals(m.optString("t"))) return null;
            if (!CALLS.contains(m.optString("ch"))) return null;
            Object id = m.get("id");
            if (!(id instanceof Integer || id instanceof Long)) return null;
            if (!(m.get("args") instanceof JSONArray)) return null;
            JSONObject out = new JSONObject();
            out.put("t", "call");
            out.put("id", m.getLong("id"));
            out.put("ch", m.getString("ch"));
            out.put("args", m.getJSONArray("args"));
            return out.toString();
        } catch (JSONException e) {
            return null;
        }
    }

    static String reply(long id, Object value) {
        try {
            JSONObject o = new JSONObject();
            o.put("t", "reply");
            o.put("id", id);
            o.put("ok", true);
            o.put("value", value == null ? JSONObject.NULL : value);
            return o.toString();
        } catch (JSONException e) {
            throw new IllegalStateException(e);
        }
    }

    /** "Cancelled" for a host request nobody can answer (no screen open). */
    static String cancelReply(String hostLine) {
        try {
            JSONObject m = new JSONObject(hostLine);
            String op = m.optString("op");
            return reply(m.getLong("id"), "save-backup".equals(op) ? Boolean.FALSE : null);
        } catch (JSONException e) {
            return "{}";
        }
    }

    static String errorResult(long id, String message) {
        try {
            JSONObject o = new JSONObject();
            o.put("t", "result");
            o.put("id", id);
            o.put("ok", false);
            o.put("error", message);
            return o.toString();
        } catch (JSONException e) {
            throw new IllegalStateException(e);
        }
    }
}

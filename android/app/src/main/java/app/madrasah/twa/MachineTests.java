package app.madrasah.twa;

import android.content.SharedPreferences;

import java.io.IOException;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.RejectedExecutionException;

import org.json.JSONException;
import org.json.JSONObject;

/**
 * What was found out about each machine, saved in the software by itself so that
 * several can be compared before buying (server/src/lib/machineTests.js). Kept on
 * this phone until the site has it: a shop may have no internet.
 */
final class MachineTests {
    private static final int LONGEST_REPORT = 30_000;

    /** One machine. */
    static final class Test {
        final String id = UUID.randomUUID().toString();
        final String serial;
        private final JSONObject facts = new JSONObject();
        private final StringBuilder report = new StringBuilder();
        private String model = "";
        private String shop = "";
        private String note = "";
        private Integer price;

        private Test(String serial) {
            this.serial = serial;
        }

        /** What worked once, the machine can do: a later "no" (a bad connection) does not undo it. */
        synchronized Test fact(String name, Object value) {
            if ("yes".equals(facts.opt(name)) && value instanceof String) return this;
            try {
                facts.put(name, value);
            } catch (JSONException e) {
                // Not a number: left out.
            }
            return this;
        }

        synchronized boolean has(String name) {
            return facts.has(name);
        }

        synchronized void note(String line) {
            if (report.length() > LONGEST_REPORT) report.delete(0, 5000);
            report.append(line).append('\n');
        }

        synchronized String report() {
            return report.toString();
        }

        synchronized String model() {
            return model;
        }

        synchronized void model(String name) {
            if (!name.isEmpty()) model = name;
        }

        /** What a person writes about it; price null = not known. */
        synchronized void details(String shop, Integer price, String note) {
            this.shop = shop;
            this.price = price;
            this.note = note;
        }

        synchronized String shop() {
            return shop;
        }

        synchronized String price() {
            return price == null ? "" : String.valueOf(price);
        }

        synchronized String ownNote() {
            return note;
        }

        private synchronized String json() throws JSONException {
            return new JSONObject().put("testId", id).put("serial", serial).put("model", model).put("shop", shop)
                    .put("price", price == null ? JSONObject.NULL : price).put("note", note)
                    .put("facts", facts).put("report", report.toString()).toString();
        }
    }

    interface Listener {
        /** status: the site's answer, 0 = not reached. waiting: how many tests are only on this phone. */
        void sent(int status, int waiting);
    }

    private final SharedPreferences waiting;
    private final String site;
    private final String token;
    private final Listener listener;
    private final ExecutorService work = Executors.newSingleThreadExecutor();
    private final Map<String, Test> bySerial = new HashMap<>();

    MachineTests(SharedPreferences waiting, String site, String token, Listener listener) {
        this.waiting = waiting;
        this.site = site;
        this.token = token;
        this.listener = listener;
    }

    /** The test of this machine; the same one when it connects again. "" = one that did not say who it is. */
    synchronized Test of(String serial) {
        Test test = bySerial.get(serial);
        if (test == null) {
            test = new Test(serial);
            if (!serial.isEmpty()) bySerial.put(serial, test);
        }
        return test;
    }

    synchronized boolean knows(String serial) {
        return bySerial.containsKey(serial);
    }

    /** On the phone at once, on the site as soon as possible. */
    void save(Test test) {
        try {
            waiting.edit().putString(test.id, test.json()).commit();
        } catch (JSONException e) {
            return;
        }
        send();
    }

    /** Also those of an earlier day. */
    void send() {
        try {
            work.execute(() -> {
                List<String> ids = new ArrayList<>(waiting.getAll().keySet());
                if (ids.isEmpty()) return;
                int status = 0;
                for (String id : ids) {
                    String text = waiting.getString(id, null);
                    if (text == null) continue;
                    status = post(text);
                    // 400: the site will never take it, so it must not wait for ever.
                    if (status == 200 || status == 400) {
                        // It may have been saved anew meanwhile; that one goes next.
                        if (text.equals(waiting.getString(id, null))) waiting.edit().remove(id).commit();
                    } else {
                        break;
                    }
                }
                listener.sent(status, waiting.getAll().size());
            });
        } catch (RejectedExecutionException e) {
            // The screen was closed; it goes the next time.
        }
    }

    /** Lets what is under way be sent. */
    void close() {
        work.shutdown();
    }

    private int post(String test) {
        try {
            byte[] body = new JSONObject(test).put("token", token).toString().getBytes(StandardCharsets.UTF_8);
            HttpURLConnection request = (HttpURLConnection) new URL(site + "/api/device/app-test").openConnection();
            request.setConnectTimeout(10_000);
            request.setReadTimeout(60_000);
            request.setRequestMethod("POST");
            request.setRequestProperty("Content-Type", "application/json");
            request.setDoOutput(true);
            request.getOutputStream().write(body);
            int status = request.getResponseCode();
            request.disconnect();
            return status;
        } catch (IOException | JSONException e) {
            return 0;
        }
    }
}

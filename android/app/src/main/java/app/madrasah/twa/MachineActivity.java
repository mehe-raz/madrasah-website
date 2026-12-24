package app.madrasah.twa;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.Intent;
import android.graphics.Color;
import android.graphics.drawable.GradientDrawable;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.provider.Settings;
import android.text.InputType;
import android.text.TextUtils;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

import java.io.IOException;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.text.ParseException;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Queue;
import java.util.Set;
import java.util.TimeZone;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ConcurrentLinkedQueue;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.Semaphore;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

import org.json.JSONException;
import org.json.JSONObject;

/**
 * Tries a fingerprint machine with only this phone, for example in the shop
 * (docs/MACHINE_SHOP_TEST.md), and by itself: it looks for a machine until there is
 * one, connects (ZkMachine), and after one yes tries how that machine can send
 * without a phone (MachineTrial, MachineRelay). Opened from the site's devices page
 * (client/src/lib/machineApp.ts). Any page can open a "madrasahmachine:" link and
 * this screen can open a door, so it first asks our own site about the pass.
 */
public class MachineActivity extends Activity {
    private static final String SITE_SCREEN = "com.google.androidbrowserhelper.trusted.LauncherActivity";
    private static final String SERIAL = "[A-Za-z0-9_-]{4,32}";
    private static final int GREEN = 0xFF047857;
    private static final int RED = 0xFFBE123C;
    private static final int GREY = 0xFF475569;

    private interface Job {
        void run(ZkMachine machine) throws IOException;
    }

    private final Handler screen = new Handler(Looper.getMainLooper());
    private final ExecutorService work = Executors.newCachedThreadPool();
    private final StringBuilder report = new StringBuilder();
    private final Queue<Job> jobs = new ConcurrentLinkedQueue<>();
    /** Which connection is the wanted one; an older one ends by itself. */
    private volatile int turn;
    private volatile boolean leaving;
    private volatile boolean stopTrial;
    /** A machine talks to one of our connections at a time. */
    private final Semaphore wire = new Semaphore(1);
    /** When a machine called this phone. */
    private final Map<String, Long> calls = new ConcurrentHashMap<>();
    /** Asked about already, or tried. */
    private final Set<String> asked = ConcurrentHashMap.newKeySet();
    /** Every machine tried is saved in the software (MachineTests). */
    private MachineTests tests;
    private volatile MachineTests.Test test;
    /** The one before is done; the same machine again is not wanted. */
    private volatile boolean wantNext;
    private int searches;
    private int losses;
    private MachineRelay relay;
    private String token;
    private String site;
    private String serial = "";

    private LinearLayout all;
    private TextView gate;
    private TextView state;
    private LinearLayout found;
    private EditText hostInput;
    private LinearLayout machineButtons;
    private TextView relayHow;
    private TextView relayState;
    private Button addButton;
    private LinearLayout testButtons;
    private TextView savedState;
    private TextView log;
    private TextView verdict;
    private Button stopButton;
    private Button trialButton;
    private LinearLayout manual;
    private AlertDialog question;

    @Override
    protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        Uri link = getIntent().getData();
        token = link == null ? null : link.getQueryParameter("token");
        site = getString(R.string.site_url);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        ScrollView scroll = new ScrollView(this);
        scroll.setBackgroundColor(0xFFF8FAFC);
        scroll.setFitsSystemWindows(true);
        all = column(scroll);
        all.setPadding(dp(16), dp(12), dp(16), dp(32));
        all.addView(text(getString(R.string.machine_title), 22, Color.BLACK));
        gate = text(getString(R.string.machine_checking), 16, GREY);
        all.addView(gate);
        setContentView(scroll);
        checkPass();
    }

    private void checkPass() {
        work.execute(() -> {
            int status = 0;
            if (token == null || !token.matches("[\\w.-]{1,2000}")) {
                status = 401;
            } else {
                try {
                    HttpURLConnection request = (HttpURLConnection) new URL(site + "/api/device/app-pass").openConnection();
                    request.setConnectTimeout(10_000);
                    request.setReadTimeout(60_000);
                    request.setRequestMethod("POST");
                    request.setRequestProperty("Content-Type", "application/json");
                    request.setDoOutput(true);
                    request.getOutputStream().write(("{\"token\":\"" + token + "\"}").getBytes(StandardCharsets.UTF_8));
                    status = request.getResponseCode();
                    request.disconnect();
                } catch (IOException e) {
                    // No internet.
                }
            }
            int answer = status;
            onScreen(() -> {
                if (answer == 200) {
                    gate.setVisibility(View.GONE);
                    build();
                    return;
                }
                gate.setText(answer == 401 ? R.string.machine_no_pass : R.string.machine_no_internet);
                gate.setTextColor(RED);
                if (answer != 401) {
                    Button again = button(R.string.machine_again, null);
                    again.setOnClickListener(v -> {
                        all.removeView(again);
                        gate.setText(R.string.machine_checking);
                        checkPass();
                    });
                    all.addView(again);
                }
            });
        });
    }

    // ---- way 1: straight to the machine ---------------------------------------------

    /** Goes on until a machine is there: it may join the hotspot only later. */
    private void search() {
        int mine = ++turn;
        searches = 0;
        found.removeAllViews();
        machineButtons.setVisibility(View.GONE);
        say(R.string.machine_searching, GREY);
        work.execute(() -> {
            try {
                while (turn == mine && !leaving) {
                    List<String> hosts = CameraFinder.neighbours();
                    Set<String> machines = hosts.isEmpty() ? java.util.Collections.emptySet() : ZkMachine.find(hosts, ZkMachine.PORT);
                    note("search: " + hosts.size() + " addresses, found " + machines);
                    if (!machines.isEmpty()) {
                        onScreen(() -> choose(mine, machines));
                        return;
                    }
                    int count = hosts.isEmpty() ? 0 : ++searches;
                    String others = count == 2 ? otherMakers(hosts) : "";
                    onScreen(() -> {
                        if (turn != mine) return;
                        showAddress();
                        say(hosts.isEmpty() ? R.string.machine_no_network : R.string.machine_none, RED);
                        if (!others.isEmpty()) line(getString(R.string.machine_other, others), RED);
                        if (count == 2) manual.setVisibility(View.VISIBLE);
                    });
                    Thread.sleep(3000);
                }
            } catch (InterruptedException e) {
                // Closing.
            }
        });
    }

    private void choose(int mine, Set<String> machines) {
        if (turn != mine) return;
        if (machines.size() == 1) {
            connect(machines.iterator().next(), 0);
            return;
        }
        say(R.string.machine_many, GREEN);
        for (String host : machines) {
            found.addView(button(host, v -> {
                wantNext = false;
                connect(host, 0);
            }));
        }
    }

    /** Machines that will never answer our questions, so that nobody waits for them. */
    private String otherMakers(List<String> hosts) throws InterruptedException {
        List<String> seen = new java.util.ArrayList<>();
        for (String host : ZkMachine.knock(hosts, 8000)) seen.add("Hikvision (" + host + ")");
        for (String host : ZkMachine.knock(hosts, 37777)) seen.add("Dahua (" + host + ")");
        note("other makers: " + seen);
        return TextUtils.join(", ", seen);
    }

    private void connect(String host, int key) {
        int mine = ++turn;
        jobs.clear();
        found.removeAllViews();
        hostInput.setText(host);
        machineButtons.setVisibility(View.GONE);
        say(R.string.machine_connecting, GREY);
        work.execute(() -> {
            wire.acquireUninterruptibly();
            try (ZkMachine machine = ZkMachine.connect(host, ZkMachine.PORT, key)) {
                String number = machine.option("~SerialNumber");
                if (wantNext && tests.knows(number)) {
                    onScreen(() -> {
                        if (turn != mine) return;
                        say(R.string.machine_same, 0xFFB45309);
                        screen.postDelayed(() -> {
                            if (turn == mine && !isDestroyed()) search();
                        }, 4000);
                    });
                    return;
                }
                wantNext = false;
                MachineTests.Test now = begin(number);
                String about = about(machine, number, now);
                boolean live = machine.listen((pin, time) -> punched(number, pin, time));
                note("live punches: " + live);
                now.fact("connected", true).fact("live", live).fact("commKey", key != 0);
                if (!now.has("settings")) now.fact("settings", settings(machine));
                tests.save(now);
                onScreen(() -> {
                    if (turn != mine) return;
                    say(about, GREEN);
                    losses = 0;
                    known(number);
                    machineButtons.setVisibility(View.VISIBLE);
                    trialButton.setOnClickListener(v -> askTrial(host, key, number));
                    if (kept(number) != null) askPutBack(host, key, number);
                    else if (asked.add(number)) askTrial(host, key, number);
                });
                while (turn == mine && !leaving) {
                    Job job = jobs.poll();
                    if (job != null) job.run(machine);
                    else machine.poll(300);
                }
            } catch (ZkMachine.NeedsKey e) {
                note("asks for a Comm Key");
                onScreen(() -> askKey(host, key != 0));
            } catch (IOException | RuntimeException e) { // also a machine that answers in an unknown way
                note("direct: " + e);
                onScreen(() -> {
                    if (turn != mine) return;
                    machineButtons.setVisibility(View.GONE);
                    say(R.string.machine_lost, RED);
                    if (++losses >= 3) {
                        manual.setVisibility(View.VISIBLE);
                        return;
                    }
                    screen.postDelayed(() -> {
                        if (turn == mine && !isDestroyed()) search();
                    }, 3000);
                });
            } finally {
                wire.release();
            }
        });
    }

    /** The test this machine belongs to, from now on the current one. */
    private MachineTests.Test begin(String number) {
        MachineTests.Test now = tests.of(number.matches(SERIAL) ? number : "");
        test = now;
        onScreen(() -> testButtons.setVisibility(View.VISIBLE));
        return now;
    }

    /** What may tell the models apart. A model answers "no" to a name it does not know. */
    private static JSONObject settings(ZkMachine machine) throws IOException {
        JSONObject own = new JSONObject();
        for (String name : new String[] {
            "~OEMVendor", "~ProductTime", "~ZKFPVersion", "MACHeader", "WirelessFunOn", "FaceFunOn", "~RFCardOn", "~LockFunOn", "~IsOnlyRFMachine",
            "PushVersion", "ICLOCKSVRURL", "IclockSvrPort", "WebServerIP", "WebServerPort", "WebServerURLModel", "IsSupportSSL", "IclockSvrFun",
        }) {
            String value = machine.setting(name);
            if (value == null) continue;
            try {
                own.put(name, value.length() > 200 ? value.substring(0, 200) : value);
            } catch (JSONException e) {
                // Never: a text.
            }
        }
        return own;
    }

    private String about(ZkMachine machine, String number, MachineTests.Test now) throws IOException {
        StringBuilder text = new StringBuilder(getString(R.string.machine_connected));
        String model = machine.option("~DeviceName");
        String version = machine.version();
        String clock = machine.time();
        int[] counts = machine.counts();
        now.model(model);
        now.fact("firmware", version).fact("platform", machine.option("~Platform"));
        if (!clock.isEmpty()) now.fact("clockOk", clockIsRight(clock));
        if (counts != null) {
            String[] names = {"people", "fingers", "punches", "mostPeople", "mostFingers", "mostPunches"};
            for (int i = 0; i < counts.length; i++) if (counts[i] >= 0 && counts[i] <= 100_000_000) now.fact(names[i], counts[i]);
        }
        text.append('\n').append(getString(R.string.machine_serial, number));
        if (!model.isEmpty()) text.append('\n').append(getString(R.string.machine_model, model));
        if (counts != null) text.append('\n').append(getString(R.string.machine_counts, counts[0], counts[1], counts[2]));
        if (!clock.isEmpty()) text.append('\n').append(getString(clockIsRight(clock) ? R.string.machine_clock : R.string.machine_clock_wrong, clock));
        note("serial " + number + ", model " + model + ", " + version + ", clock " + clock
                + ", platform " + machine.option("~Platform") + ", cloud server set to " + machine.option("WebServerIP") + ":" + machine.option("WebServerPort"));
        return text.toString();
    }

    private static boolean clockIsRight(String clock) {
        SimpleDateFormat format = new SimpleDateFormat("yyyy-MM-dd HH:mm:ss", Locale.US);
        format.setTimeZone(TimeZone.getTimeZone("Asia/Dhaka"));
        try {
            return Math.abs(format.parse(clock).getTime() - System.currentTimeMillis()) < 2 * 60_000;
        } catch (ParseException e) {
            return false;
        }
    }

    private void punched(String number, String pin, String time) {
        note("finger: " + pin + " at " + time);
        line(getString(R.string.machine_punch, pin, time), GREEN);
        if (!number.matches(SERIAL)) return;
        try {
            work.execute(() -> reached(number, MachineRelay.sendPunch(site, number, pin, time)));
        } catch (RejectedExecutionException e) {
            // The screen was just closed.
        }
    }

    private void openDoor() {
        jobs.add(machine -> {
            boolean opened = machine.unlock(3);
            note("door: " + opened);
            MachineTests.Test now = test;
            if (now != null) tests.save(now.fact("door", opened ? "yes" : "no"));
            line(getString(opened ? R.string.machine_door_ok : R.string.machine_door_no), opened ? GREEN : RED);
        });
    }

    private void askKey(String host, boolean wrong) {
        EditText input = input(InputType.TYPE_CLASS_NUMBER | InputType.TYPE_NUMBER_VARIATION_PASSWORD);
        say(R.string.machine_key_needed, RED);
        new AlertDialog.Builder(this)
                .setTitle(wrong ? R.string.machine_key_wrong : R.string.machine_key_needed)
                .setView(input)
                .setPositiveButton(R.string.machine_connect, (d, w) -> {
                    try {
                        connect(host, Integer.parseInt(input.getText().toString()));
                    } catch (NumberFormatException e) {
                        askKey(host, true);
                    }
                })
                .setNegativeButton(R.string.camera_close, null)
                .show();
    }

    // ---- how it can send by itself -----------------------------------------------------

    private void askTrial(String host, int key, String number) {
        if (!number.matches(SERIAL)) return;
        ask(R.string.machine_trial_ask, R.string.machine_trial_yes, () -> trial(host, key, number, false), R.string.machine_trial_no, null);
    }

    private void askPutBack(String host, int key, String number) {
        ask(R.string.machine_back_ask, R.string.machine_back_yes, () -> trial(host, key, number, true), R.string.machine_later, null);
    }

    private void ask(int what, int yes, Runnable onYes, int no, Runnable onNo) {
        if (question != null) question.dismiss();
        question = new AlertDialog.Builder(this)
                .setMessage(what)
                .setCancelable(false)
                .setPositiveButton(yes, (d, w) -> onYes.run())
                .setNegativeButton(no, (d, w) -> {
                    if (onNo != null) onNo.run();
                })
                .show();
    }

    private void trial(String host, int key, String number, boolean onlyBack) {
        ++turn; // ends the live connection
        jobs.clear();
        stopTrial = false;
        asked.add(number);
        machineButtons.setVisibility(View.GONE);
        verdict.setText("");
        stopButton.setVisibility(onlyBack ? View.GONE : View.VISIBLE);
        say(onlyBack ? R.string.machine_putting_back : R.string.machine_trial_start, GREY);
        Outside world = new Outside(host, key, number);
        MachineTrial trial = new MachineTrial(Uri.parse(site).getHost(), world, kept(number));
        work.execute(() -> {
            MachineTrial.Result result = null;
            boolean stopped = false;
            wire.acquireUninterruptibly();
            try {
                if (!onlyBack) result = trial.run();
            } catch (MachineTrial.Stopped e) {
                stopped = true;
            } catch (IOException | RuntimeException e) {
                note("trial: " + e);
            } finally {
                wire.release();
            }
            note("trial result: " + result);
            if (!onlyBack) {
                MachineTests.Test now = tests.of(number);
                for (Map.Entry<MachineTrial.Way, String> one : trial.outcome.entrySet()) {
                    now.fact(one.getKey() == MachineTrial.Way.INTERNET ? "internet" : one.getKey() == MachineTrial.Way.PHONE ? "ip" : "url", one.getValue());
                }
                if (result == MachineTrial.Result.NO_SETTING) now.fact("noServerSetting", true);
                tests.save(now);
            }
            if (result == MachineTrial.Result.INTERNET && !leaving) {
                onScreen(() -> {
                    stopButton.setVisibility(View.GONE);
                    judge(R.string.machine_best, GREEN);
                    say(R.string.machine_connected, GREEN);
                    ask(R.string.machine_keep_ask, R.string.machine_keep_shop, () -> putBack(trial, world), R.string.machine_keep_ours, () -> {
                        trial.use();
                        search();
                    });
                });
                return;
            }
            MachineTrial.Result answer = result;
            boolean cut = !stopped && !onlyBack && result == null;
            onScreen(() -> {
                stopButton.setVisibility(View.GONE);
                if (cut) judge(R.string.machine_trial_cut, RED);
                else if (answer != null && !world.siteAnswered) judge(R.string.machine_trial_no_internet, RED);
                else if (answer == MachineTrial.Result.PHONE) judge(R.string.machine_http, 0xFFB45309);
                else if (answer == MachineTrial.Result.NONE) judge(R.string.machine_only_direct, RED);
                else if (answer == MachineTrial.Result.NO_SETTING) {
                    judge(R.string.machine_no_setting, RED);
                    manual.setVisibility(View.VISIBLE);
                }
            });
            back(trial, world);
        });
    }

    private void putBack(MachineTrial trial, Outside world) {
        work.execute(() -> back(trial, world));
    }

    /** Also when the screen is already closed: the machine is somebody else's. */
    private void back(MachineTrial trial, Outside world) {
        world.ending = true;
        if (kept(world.number) == null) { // nothing was changed
            onScreen(this::search);
            return;
        }
        onScreen(() -> say(R.string.machine_putting_back, GREY));
        boolean done = false;
        wire.acquireUninterruptibly();
        try {
            trial.putBack();
            done = true;
        } catch (IOException | RuntimeException e) {
            note("put back: " + e);
        } finally {
            wire.release();
        }
        boolean good = done;
        onScreen(() -> {
            line(getString(good ? R.string.machine_back_done : R.string.machine_back_failed), good ? GREEN : RED);
            search();
        });
    }

    private void judge(int what, int color) {
        verdict.setText(what);
        verdict.setTextColor(color);
        note(getString(what));
    }

    /** The settings a machine had before our trial, kept until they are back in it. */
    private Map<String, String> kept(String number) {
        String text = getSharedPreferences("machines", MODE_PRIVATE).getString(number, null);
        if (text == null) return null;
        try {
            JSONObject json = new JSONObject(text);
            Map<String, String> own = new LinkedHashMap<>();
            for (Iterator<String> names = json.keys(); names.hasNext(); ) {
                String name = names.next();
                own.put(name, json.getString(name));
            }
            return own;
        } catch (JSONException e) {
            return null;
        }
    }

    /** What the trial needs of this phone. */
    private final class Outside implements MachineTrial.World {
        private static final int AWAY_MS = 110_000;
        private final int key;
        private final String number;
        private String host;
        volatile boolean siteAnswered;
        private volatile long answeredAt;
        volatile boolean ending;

        Outside(String host, int key, String number) {
            this.host = host;
            this.key = key;
            this.number = number;
        }

        @Override
        public ZkMachine connect() throws IOException {
            long until = System.nanoTime() + AWAY_MS * 1_000_000L;
            for (int n = 1; ; n++) {
                if (stopped()) throw new MachineTrial.Stopped();
                try {
                    // After a restart it may have got another address.
                    for (String one : n % 3 == 0 ? ZkMachine.find(CameraFinder.neighbours(), ZkMachine.PORT) : java.util.Collections.singleton(host)) {
                        ZkMachine machine = at(one);
                        if (machine != null) return machine;
                    }
                    if (System.nanoTime() > until) throw new IOException("machine is gone");
                    Thread.sleep(2000);
                } catch (InterruptedException e) {
                    throw new MachineTrial.Stopped();
                }
            }
        }

        private ZkMachine at(String one) throws ZkMachine.NeedsKey {
            ZkMachine machine = null;
            try {
                machine = ZkMachine.connect(one, ZkMachine.PORT, key);
                if (number.equals(machine.option("~SerialNumber"))) {
                    host = one;
                    return machine;
                }
            } catch (ZkMachine.NeedsKey e) {
                if (one.equals(host)) throw e;
            } catch (IOException e) {
                note("not yet: " + e);
            }
            if (machine != null) machine.close();
            return null;
        }

        @Override
        public long siteHeard() {
            try {
                HttpURLConnection request = (HttpURLConnection) new URL(site + "/api/device/app-contact").openConnection();
                request.setConnectTimeout(10_000);
                request.setReadTimeout(20_000);
                request.setRequestMethod("POST");
                request.setRequestProperty("Content-Type", "application/json");
                request.setDoOutput(true);
                request.getOutputStream().write(("{\"token\":\"" + token + "\",\"serial\":\"" + number + "\"}").getBytes(StandardCharsets.UTF_8));
                int status = request.getResponseCode();
                String text = "";
                if (status == 200) {
                    siteAnswered = true;
                    answeredAt = System.nanoTime();
                    byte[] part = new byte[200];
                    int n = request.getInputStream().read(part);
                    text = n > 0 ? new String(part, 0, n, StandardCharsets.UTF_8) : "";
                } else {
                    note("site asked: " + status);
                }
                request.disconnect();
                Matcher ago = Pattern.compile("\"ago\":(\\d{1,15})").matcher(text);
                return ago.find() ? Long.parseLong(ago.group(1)) : -1;
            } catch (IOException e) {
                note("site asked: " + e);
                return -1;
            }
        }

        @Override
        public boolean siteSure() {
            return siteAnswered && System.nanoTime() - answeredAt < 20_000_000_000L;
        }

        @Override
        public long phoneHeard() {
            Long at = calls.get(number);
            return at == null ? -1 : (System.nanoTime() - at) / 1_000_000;
        }

        @Override
        public String phoneHost() {
            if (relay == null) return null;
            List<String> own = CameraFinder.ownAddresses();
            String start = host.substring(0, host.lastIndexOf('.') + 1);
            for (String one : own) if (one.startsWith(start)) return one;
            return own.isEmpty() ? null : own.get(0);
        }

        @Override
        public int phonePort() {
            return relay.port();
        }

        @Override
        public void keep(Map<String, String> own) {
            // commit: written before the machine is touched
            getSharedPreferences("machines", MODE_PRIVATE).edit().putString(number, new JSONObject(own).toString()).commit();
        }

        @Override
        public void forget() {
            getSharedPreferences("machines", MODE_PRIVATE).edit().remove(number).commit();
        }

        @Override
        public void trying(MachineTrial.Way way, boolean restarted) {
            note("trying " + way + (restarted ? ", restarted" : ""));
            int what = way == MachineTrial.Way.INTERNET ? R.string.machine_trying_internet : R.string.machine_trying_phone;
            onScreen(() -> say(getString(what) + (restarted ? "\n" + getString(R.string.machine_restarting) : ""), GREY));
        }

        @Override
        public void note(String what) {
            MachineActivity.this.note(what);
        }

        @Override
        public boolean stopped() {
            return !ending && (stopTrial || leaving);
        }
    }

    // ---- way 2: this phone is the machine's server --------------------------------------

    private void startRelay() {
        for (int port = MachineRelay.PORT; relay == null && port < MachineRelay.PORT + 5; port++) {
            try {
                relay = new MachineRelay(site, port, this::heard);
            } catch (IOException e) {
                note("port " + port + ": " + e);
            }
        }
        showAddress();
    }

    private void showAddress() {
        if (relayHow == null) return;
        List<String> own = CameraFinder.ownAddresses();
        if (relay == null || own.isEmpty()) relayHow.setText(R.string.machine_no_network);
        else relayHow.setText(getString(R.string.machine_relay_how, TextUtils.join(" / ", own), String.valueOf(relay.port())));
    }

    private void heard(String number, String path, int status, String punches) {
        note("cloud: " + path + " -> " + status);
        calls.put(number, System.nanoTime());
        // Set by hand in its menu, perhaps a machine that does not answer the phone itself.
        if (number.matches(SERIAL) && !calls.containsKey(number + "#")) {
            calls.put(number + "#", 0L);
            MachineTests.Test now = begin(number);
            if (!now.has("ip")) tests.save(now.fact("ip", "yes"));
        }
        onScreen(() -> {
            relayState.setText(getString(R.string.machine_relay_heard, number));
            relayState.setTextColor(GREEN);
            known(number);
        });
        if (punches == null) return;
        for (String row : punches.split("\r?\n")) {
            String[] part = row.split("\t");
            if (part.length > 1) line(getString(R.string.machine_punch, part[0].trim(), part[1]), GREEN);
        }
        reached(number, status);
    }

    // ---- both ------------------------------------------------------------------------

    private void reached(String number, int status) {
        note("site answered " + status + " for " + number);
        if (tests.knows(number)) {
            MachineTests.Test now = tests.of(number);
            // 401: it arrived, the machine is only not registered.
            if (status == 200 || status == 401) tests.save(now.fact("finger", "yes"));
            else if (!now.has("finger")) tests.save(now.fact("finger", "unknown"));
        }
        if (status == 200) line(getString(R.string.machine_saved), GREEN);
        else if (status == 401) line(getString(R.string.machine_not_added), RED);
        else line(getString(R.string.machine_not_sent), RED);
    }

    private void known(String number) {
        if (!number.matches(SERIAL)) return;
        serial = number;
        addButton.setVisibility(View.VISIBLE);
    }

    /** To the site's devices page, with the serial number filled in. */
    private void addToSite() {
        Uri page = Uri.parse(site + "/attendance-devices").buildUpon()
                .appendQueryParameter("sn", serial)
                .appendQueryParameter("app", getPackageName())
                .build();
        startActivity(new Intent(Intent.ACTION_VIEW, page).setClassName(this, SITE_SCREEN));
    }

    private void shareReport() {
        String text;
        synchronized (report) {
            text = report.toString();
        }
        startActivity(Intent.createChooser(new Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, text), null));
    }

    /** For whoever has to find out why a machine does not work. */
    private void note(String what) {
        String time = new SimpleDateFormat("HH:mm:ss", Locale.US).format(new Date());
        synchronized (report) {
            if (report.length() > 60_000) report.delete(0, 20_000);
            report.append(time).append(' ').append(what).append('\n');
        }
        MachineTests.Test now = test;
        if (now != null) now.note(time + " " + what);
    }

    // ---- several machines, one after the other --------------------------------------------

    private void nextMachine() {
        if (stopButton.getVisibility() == View.VISIBLE) return; // a trial is on
        MachineTests.Test old = test;
        if (old != null) tests.save(old);
        test = null;
        wantNext = true;
        verdict.setText("");
        log.setText("");
        testButtons.setVisibility(View.GONE);
        addButton.setVisibility(View.GONE);
        search();
    }

    /** Shop and price; also for a machine the phone could not talk to. */
    private void askDetails(MachineTests.Test about, boolean askModel) {
        LinearLayout form = new LinearLayout(this);
        form.setOrientation(LinearLayout.VERTICAL);
        form.setPadding(dp(20), dp(8), dp(20), 0);
        EditText model = field(form, R.string.machine_model_hint, InputType.TYPE_CLASS_TEXT, about.model(), 80);
        if (!askModel) model.setVisibility(View.GONE);
        EditText shop = field(form, R.string.machine_shop_hint, InputType.TYPE_CLASS_TEXT, about.shop(), 120);
        EditText price = field(form, R.string.machine_price_hint, InputType.TYPE_CLASS_NUMBER, about.price(), 7);
        EditText own = field(form, R.string.machine_note_hint, InputType.TYPE_CLASS_TEXT, about.ownNote(), 500);
        new AlertDialog.Builder(this)
                .setTitle(R.string.machine_details)
                .setView(form)
                .setPositiveButton(R.string.machine_save, (d, w) -> {
                    String cost = price.getText().toString();
                    about.model(model.getText().toString().trim());
                    about.details(shop.getText().toString().trim(), cost.isEmpty() ? null : Integer.valueOf(cost), own.getText().toString().trim());
                    tests.save(about);
                })
                .setNegativeButton(R.string.camera_close, null)
                .show();
    }

    private EditText field(LinearLayout form, int hint, int type, String value, int longest) {
        EditText field = input(type);
        field.setHint(hint);
        field.setText(value);
        field.setFilters(new android.text.InputFilter[] {new android.text.InputFilter.LengthFilter(longest)});
        form.addView(field);
        return field;
    }

    private void saveUnreachable() {
        MachineTests.Test none = tests.of("");
        none.fact("connected", false);
        synchronized (report) {
            none.note(report.length() > 4000 ? report.substring(report.length() - 4000) : report.toString());
        }
        askDetails(none, true);
    }

    private void saved(int status, int waiting) {
        onScreen(() -> {
            boolean good = waiting == 0;
            savedState.setText(good ? getString(R.string.machine_test_saved) : getString(status == 401 ? R.string.machine_test_old_pass : R.string.machine_test_waiting, waiting));
            savedState.setTextColor(good ? GREEN : 0xFFB45309);
        });
    }

    private void compare() {
        Uri page = Uri.parse(site + "/attendance-devices").buildUpon()
                .appendQueryParameter("tests", "1")
                .appendQueryParameter("app", getPackageName())
                .build();
        startActivity(new Intent(Intent.ACTION_VIEW, page).setClassName(this, SITE_SCREEN));
    }

    private void line(String what, int color) {
        String time = new SimpleDateFormat("h:mm:ss", Locale.US).format(new Date());
        onScreen(() -> {
            CharSequence old = log.getText();
            android.text.SpannableStringBuilder now = new android.text.SpannableStringBuilder(time + "  " + what + "\n");
            now.setSpan(new android.text.style.ForegroundColorSpan(color), 0, now.length(), 0);
            log.setText(now.append(old.length() > 4000 ? old.subSequence(0, 4000) : old));
        });
    }

    @Override
    protected void onResume() {
        super.onResume();
        showAddress(); // the hotspot may have been switched on meanwhile
    }

    @Override
    protected void onDestroy() {
        if (question != null) question.dismiss();
        super.onDestroy();
        leaving = true;
        if (tests != null) {
            MachineTests.Test now = test;
            if (now != null) tests.save(now);
            tests.close();
        }
        MachineRelay old = relay;
        if (old != null) {
            work.execute(() -> {
                try {
                    old.close();
                } catch (IOException e) {
                    // Closed anyway.
                }
            });
        }
        work.shutdown();
    }

    // ---- the screen --------------------------------------------------------------------

    private void build() {
        LinearLayout network = card(R.string.machine_step_network);
        network.addView(text(getString(R.string.machine_network_how), 15, GREY));
        network.addView(button(R.string.machine_open_settings, v -> startActivity(new Intent(Settings.ACTION_WIRELESS_SETTINGS))));

        LinearLayout direct = card(R.string.machine_way_direct);
        state = text("", 16, GREY);
        direct.addView(state);
        found = column(direct);
        stopButton = button(R.string.machine_trial_stop, v -> {
            stopTrial = true;
            v.setVisibility(View.GONE);
        });
        stopButton.setVisibility(View.GONE);
        direct.addView(stopButton);
        verdict = text("", 17, GREY);
        direct.addView(verdict);
        machineButtons = column(direct);
        machineButtons.addView(text(getString(R.string.machine_try_finger), 16, Color.BLACK));
        machineButtons.addView(button(R.string.machine_door, v -> openDoor()));
        trialButton = button(R.string.machine_trial, null);
        machineButtons.addView(trialButton);
        machineButtons.setVisibility(View.GONE);

        LinearLayout results = card(R.string.machine_results);
        savedState = text("", 15, GREY);
        results.addView(savedState);
        testButtons = column(results);
        testButtons.addView(button(R.string.machine_details, v -> {
            MachineTests.Test now = test;
            if (now != null) askDetails(now, now.model().isEmpty());
        }));
        testButtons.addView(button(R.string.machine_next, v -> nextMachine()));
        testButtons.setVisibility(View.GONE);
        results.addView(button(R.string.machine_compare, v -> compare()));
        addButton = button(R.string.machine_add, v -> addToSite());
        addButton.setVisibility(View.GONE);
        results.addView(addButton);
        log = text("", 15, GREY);
        results.addView(log);
        results.addView(button(R.string.machine_share, v -> shareReport()));

        all.addView(button(R.string.machine_manual, v -> manual.setVisibility(manual.getVisibility() == View.GONE ? View.VISIBLE : View.GONE)));
        manual = card(R.string.machine_manual);
        manual.setVisibility(View.GONE);
        hostInput = input(InputType.TYPE_CLASS_PHONE);
        hostInput.setHint(R.string.machine_host_hint);
        manual.addView(hostInput);
        manual.addView(button(R.string.machine_connect, v -> {
            String host = hostInput.getText().toString().trim();
            if (stopButton.getVisibility() == View.GONE && host.matches("\\d{1,3}(\\.\\d{1,3}){3}")) connect(host, 0);
        }));
        relayHow = text("", 16, Color.BLACK);
        relayHow.setTextIsSelectable(true);
        manual.addView(relayHow);
        relayState = text(getString(R.string.machine_relay_waiting), 15, GREY);
        manual.addView(relayState);

        manual.addView(button(R.string.machine_unreachable, v -> saveUnreachable()));

        all.addView(button(R.string.camera_close, v -> finish()));
        tests = new MachineTests(getSharedPreferences("machine_tests", MODE_PRIVATE), site, token, this::saved);
        tests.send();
        startRelay();
        search();
    }

    private void say(int what, int color) {
        say(getString(what), color);
    }

    private void say(String what, int color) {
        state.setText(what);
        state.setTextColor(color);
    }

    private void onScreen(Runnable change) {
        screen.post(() -> {
            if (!isFinishing() && !isDestroyed()) change.run();
        });
    }

    private LinearLayout card(int title) {
        LinearLayout card = column(all);
        GradientDrawable white = new GradientDrawable();
        white.setColor(Color.WHITE);
        white.setCornerRadius(dp(12));
        white.setStroke(dp(1), 0xFFCBD5E1);
        card.setBackground(white);
        card.setPadding(dp(14), dp(10), dp(14), dp(12));
        ((LinearLayout.LayoutParams) card.getLayoutParams()).topMargin = dp(12);
        card.addView(text(getString(title), 18, Color.BLACK));
        return card;
    }

    private LinearLayout column(ViewGroup parent) {
        LinearLayout column = new LinearLayout(this);
        column.setOrientation(LinearLayout.VERTICAL);
        parent.addView(column, parent instanceof LinearLayout
                ? new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT)
                : new ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        return column;
    }

    private TextView text(String what, int size, int color) {
        TextView text = new TextView(this);
        text.setText(what);
        text.setTextSize(size);
        text.setTextColor(color);
        text.setPadding(0, dp(4), 0, dp(4));
        return text;
    }

    private EditText input(int type) {
        EditText input = new EditText(this);
        input.setInputType(type);
        input.setTextColor(Color.BLACK);
        input.setHintTextColor(0xFF94A3B8);
        return input;
    }

    private Button button(int label, View.OnClickListener onClick) {
        return button(getString(label), onClick);
    }

    private Button button(String label, View.OnClickListener onClick) {
        Button button = new Button(this);
        button.setText(label);
        button.setAllCaps(false);
        button.setOnClickListener(onClick);
        return button;
    }

    private int dp(int size) {
        return Math.round(size * getResources().getDisplayMetrics().density);
    }
}

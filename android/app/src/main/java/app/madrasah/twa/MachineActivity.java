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
import java.util.List;
import java.util.Locale;
import java.util.Queue;
import java.util.Set;
import java.util.TimeZone;
import java.util.concurrent.ConcurrentLinkedQueue;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.RejectedExecutionException;

/**
 * Tries a fingerprint machine with only this phone, for example in the shop
 * (docs/MACHINE_SHOP_TEST.md): straight to the machine (ZkMachine), and as its
 * "Cloud Server" (MachineRelay). Opened from the site's devices page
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
    private TextView log;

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

    private void search() {
        found.removeAllViews();
        say(R.string.machine_searching, GREY);
        work.execute(() -> {
            List<String> hosts = CameraFinder.neighbours();
            Set<String> machines;
            try {
                machines = ZkMachine.find(hosts, ZkMachine.PORT);
            } catch (InterruptedException e) {
                return;
            }
            note("search: " + hosts.size() + " addresses, found " + machines);
            onScreen(() -> {
                if (hosts.isEmpty()) {
                    say(R.string.machine_no_network, RED);
                } else if (machines.isEmpty()) {
                    say(R.string.machine_none, RED);
                } else if (machines.size() == 1) {
                    connect(machines.iterator().next(), 0);
                } else {
                    say(R.string.machine_many, GREEN);
                    for (String host : machines) found.addView(button(host, v -> connect(host, 0)));
                }
            });
        });
    }

    private void connect(String host, int key) {
        int mine = ++turn;
        jobs.clear();
        found.removeAllViews();
        hostInput.setText(host);
        machineButtons.setVisibility(View.GONE);
        say(R.string.machine_connecting, GREY);
        work.execute(() -> {
            try (ZkMachine machine = ZkMachine.connect(host, ZkMachine.PORT, key)) {
                String number = machine.option("~SerialNumber");
                String about = about(machine, number);
                boolean live = machine.listen((pin, time) -> punched(number, pin, time));
                note("live punches: " + live);
                onScreen(() -> {
                    if (turn != mine) return;
                    say(about, GREEN);
                    known(number);
                    machineButtons.setVisibility(View.VISIBLE);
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
                });
            }
        });
    }

    private String about(ZkMachine machine, String number) throws IOException {
        StringBuilder text = new StringBuilder(getString(R.string.machine_connected));
        String model = machine.option("~DeviceName");
        String version = machine.version();
        String clock = machine.time();
        int[] counts = machine.counts();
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
        super.onDestroy();
        leaving = true;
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
        direct.addView(text(getString(R.string.machine_direct_how), 15, GREY));
        direct.addView(button(R.string.machine_search, v -> search()));
        found = column(direct);
        hostInput = input(InputType.TYPE_CLASS_PHONE);
        hostInput.setHint(R.string.machine_host_hint);
        direct.addView(hostInput);
        direct.addView(button(R.string.machine_connect, v -> {
            String host = hostInput.getText().toString().trim();
            if (host.matches("\\d{1,3}(\\.\\d{1,3}){3}")) connect(host, 0);
        }));
        state = text("", 16, GREY);
        direct.addView(state);
        machineButtons = column(direct);
        machineButtons.addView(text(getString(R.string.machine_try_finger), 16, Color.BLACK));
        machineButtons.addView(button(R.string.machine_door, v -> openDoor()));
        machineButtons.setVisibility(View.GONE);

        LinearLayout cloud = card(R.string.machine_way_cloud);
        relayHow = text("", 16, Color.BLACK);
        relayHow.setTextIsSelectable(true);
        cloud.addView(relayHow);
        relayState = text(getString(R.string.machine_relay_waiting), 15, GREY);
        cloud.addView(relayState);

        LinearLayout results = card(R.string.machine_results);
        addButton = button(R.string.machine_add, v -> addToSite());
        addButton.setVisibility(View.GONE);
        results.addView(addButton);
        log = text("", 15, GREY);
        results.addView(log);
        results.addView(button(R.string.machine_share, v -> shareReport()));
        all.addView(button(R.string.camera_close, v -> finish()));
        startRelay();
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

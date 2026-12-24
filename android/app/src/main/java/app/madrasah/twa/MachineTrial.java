package app.madrasah.twa;

import java.io.IOException;
import java.util.LinkedHashMap;
import java.util.Map;

/**
 * Finds out how a machine can send its punches by itself, without anybody in its
 * menus: writes the server address into the machine, waits whether it calls, and
 * takes the next way when it does not. First the internet (HTTPS), then this phone
 * (plain HTTP, for older models). docs/MACHINE_SHOP_TEST.md. The names of the
 * settings come from resellers' guides, not from the maker; what a model does not
 * know is left alone. Slow: never on the screen's own thread.
 */
final class MachineTrial {
    enum Way { INTERNET, PHONE, PHONE_URL }

    enum Result { INTERNET, PHONE, NONE, NO_SETTING }

    static final class Stopped extends IOException {}

    /** What the trial needs from outside. */
    interface World {
        /** Connects again, also when the machine got another address. */
        ZkMachine connect() throws IOException;

        /** Milliseconds since the machine called our site by itself, -1 = never or not known. */
        long siteHeard();

        /** False: the site did not answer just now, so "no call" proves nothing. */
        default boolean siteSure() {
            return true;
        }

        /** Milliseconds since it called this phone, -1 = never. */
        long phoneHeard();

        /** This phone, where the machine can reach it. */
        String phoneHost();

        int phonePort();

        /** Must be kept until forget(): the machine's own settings, before anything is changed. */
        void keep(Map<String, String> own);

        void forget();

        void trying(Way way, boolean restarted);

        void note(String what);

        boolean stopped();
    }

    private static final String[] SETTINGS = {
        "ICLOCKSVRURL", "IclockSvrPort", "WebServerIP", "WebServerPort", "WebServerURLModel", "IsSupportSSL", "IclockSvrFun",
    };

    /** How long to wait for a call: at once, and after a restart. Shorter in tests. */
    static long atOnceMs = 20_000;
    static long restartMs = 120_000;
    static long lookMs = 4_000;

    private final String siteHost;
    private final World world;
    private Map<String, String> own;
    /** What each way tried came to: "yes", "no" or "unknown". */
    final Map<Way, String> outcome = new LinkedHashMap<>();

    /** kept: from an earlier trial that did not get to its end, or null. */
    MachineTrial(String siteHost, World world, Map<String, String> kept) {
        this.siteHost = siteHost;
        this.world = world;
        own = kept;
    }

    /** The machine keeps the last tried address; call putBack() or use(). */
    Result run() throws IOException {
        if (own == null) {
            Map<String, String> read = new LinkedHashMap<>();
            try (ZkMachine machine = world.connect()) {
                for (String name : SETTINGS) {
                    String value = machine.setting(name);
                    if (value != null) read.put(name, value);
                }
            }
            world.note("own settings: " + read);
            if (!read.containsKey("ICLOCKSVRURL") && !read.containsKey("WebServerIP")) return Result.NO_SETTING;
            world.keep(read);
            own = read;
        }
        boolean any = false;
        for (Way way : Way.values()) {
            if (way != Way.INTERNET && world.phoneHost() == null) continue;
            Map<String, String> wanted = settings(way);
            if (wanted.isEmpty()) continue;
            if (!write(wanted, false, false)) continue;
            any = true;
            boolean called = called(way);
            outcome.put(way, called ? "yes" : way != Way.INTERNET || world.siteSure() ? "no" : "unknown");
            if (called) return way == Way.INTERNET ? Result.INTERNET : Result.PHONE;
        }
        return any ? Result.NONE : Result.NO_SETTING;
    }

    /** After Result.INTERNET: leaves the machine as it is now, calling our site. */
    void use() {
        world.forget();
        own = null;
    }

    /** The machine as it was before the trial. */
    void putBack() throws IOException {
        if (own == null) return;
        if (!write(own, true, true)) throw new IOException("not put back");
        world.forget();
        own = null;
    }

    /** Only the settings this model has. Empty: it cannot be told this way. */
    private Map<String, String> settings(Way way) {
        Map<String, String> all = new LinkedHashMap<>();
        boolean internet = way == Way.INTERNET;
        boolean url = way != Way.PHONE; // a whole address ("Domain Name: on") instead of an IP
        String port = internet ? "443" : String.valueOf(world.phonePort());
        String host = internet ? siteHost : world.phoneHost();
        all.put("ICLOCKSVRURL", internet ? "https://" + host : url ? "http://" + host + ":" + port : host);
        all.put("IclockSvrPort", port);
        if (!url) all.put("WebServerIP", host);
        all.put("WebServerPort", port);
        all.put("WebServerURLModel", url ? "1" : "0");
        all.put("IsSupportSSL", internet ? "1" : "0");
        all.put("IclockSvrFun", "1");
        all.keySet().retainAll(own.keySet());
        if (!all.containsKey("ICLOCKSVRURL") && !all.containsKey("WebServerIP")) all.clear();
        return all;
    }

    /** False: the machine did not take the address (strict: or anything else). */
    private boolean write(Map<String, String> wanted, boolean restart, boolean strict) throws IOException {
        try (ZkMachine machine = world.connect()) {
            boolean taken = true;
            for (Map.Entry<String, String> one : wanted.entrySet()) {
                boolean good = machine.set(one.getKey(), one.getValue()) && one.getValue().equals(machine.setting(one.getKey()));
                if (!good) {
                    world.note("not taken: " + one);
                    // The other settings are missing in many models; without an address there is nothing to wait for.
                    if (strict || one.getKey().equals("ICLOCKSVRURL") || !wanted.containsKey("ICLOCKSVRURL")) taken = false;
                }
            }
            machine.useSettings();
            world.note("written " + taken + ": " + wanted);
            if (restart) machine.restart();
            return taken;
        }
    }

    private boolean called(Way way) throws IOException {
        long start = System.nanoTime();
        world.trying(way, false);
        if (wait(way, start, atOnceMs)) return true;
        world.trying(way, true);
        try (ZkMachine machine = world.connect()) {
            machine.restart();
        }
        return wait(way, start, atOnceMs + restartMs);
    }

    private boolean wait(Way way, long start, long until) throws IOException {
        while (true) {
            if (world.stopped()) throw new Stopped();
            long passed = (System.nanoTime() - start) / 1_000_000; // before asking: the answer may take long
            long ago = way == Way.INTERNET ? world.siteHeard() : world.phoneHeard();
            if (ago >= 0 && ago < passed) {
                world.note(way + " works, after " + passed / 1000 + " s");
                return true;
            }
            if (passed >= until) {
                world.note(way + ": no call");
                return false;
            }
            try {
                Thread.sleep(lookMs);
            } catch (InterruptedException e) {
                throw new Stopped();
            }
        }
    }
}

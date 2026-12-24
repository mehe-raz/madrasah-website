package app.madrasah.twa;

import java.io.Closeable;
import java.io.IOException;
import java.net.DatagramPacket;
import java.net.DatagramSocket;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.net.SocketTimeoutException;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;

/**
 * Talks to a ZKTeco machine on the same network, on its own port 4370: no server,
 * no setting in the machine's menu (docs/MACHINE_SHOP_TEST.md). The maker does not
 * publish this language; it follows the open pyzk library and was NOT yet tried on
 * a real machine. Slow, and for one thread at a time: never the screen's own.
 */
final class ZkMachine implements Closeable {
    static final int PORT = 4370;

    /** The machine asks for its Comm Key (a number), or refuses the one given. */
    static final class NeedsKey extends IOException {}

    interface Punches {
        /** time: the machine's own, "yyyy-MM-dd HH:mm:ss". */
        void punched(String pin, String time);
    }

    private static final int UNLOCK = 31;
    private static final int OPTION = 11;
    private static final int SET_OPTION = 12;
    private static final int COUNTS = 50;
    private static final int TIME = 201;
    private static final int EVENT = 500;
    private static final int CONNECT = 1000;
    private static final int EXIT = 1001;
    private static final int RESTART = 1004;
    private static final int USE_OPTIONS = 1014;
    private static final int VERSION = 1100;
    private static final int LOGIN = 1102;
    private static final int OK = 2000;
    private static final int NOT_ALLOWED = 2005;

    private static final int KNOCK_MS = 1500;
    private static final int ANSWER_MS = 5000;

    private final Socket tcp;
    private final DatagramSocket udp;
    private final InetSocketAddress address;
    private Punches listener = (pin, time) -> {};
    private byte[] unread = new byte[0];
    private int session;
    private int count;

    private static final class Packet {
        int command;
        int session;
        byte[] data;
    }

    private ZkMachine(Socket tcp, DatagramSocket udp, InetSocketAddress address) {
        this.tcp = tcp;
        this.udp = udp;
        this.address = address;
    }

    // ---- finding and connecting ---------------------------------------------------

    /** Addresses where a machine answers. */
    static Set<String> find(List<String> hosts, int port) throws InterruptedException {
        return search(hosts, port, true);
    }

    /** Addresses with this door open, whoever lives there. */
    static Set<String> knock(List<String> hosts, int port) throws InterruptedException {
        return search(hosts, port, false);
    }

    private static Set<String> search(List<String> hosts, int port, boolean older) throws InterruptedException {
        Set<String> found = java.util.Collections.synchronizedSet(new LinkedHashSet<>());
        ExecutorService pool = Executors.newFixedThreadPool(64);
        for (String host : hosts) {
            pool.execute(() -> {
                try (Socket socket = new Socket()) {
                    socket.connect(new InetSocketAddress(host, port), KNOCK_MS);
                    found.add(host);
                } catch (IOException e) {
                    // Nobody, or an older machine: asked below.
                }
            });
        }
        if (older) askOlder(hosts, port, found);
        pool.shutdown();
        pool.awaitTermination(15, TimeUnit.SECONDS);
        return new LinkedHashSet<>(found);
    }

    /** Older machines only know UDP. */
    private static void askOlder(List<String> hosts, int port, Set<String> found) {
        byte[] hello = packet(CONNECT, 0, 0, new byte[0]);
        try (DatagramSocket socket = new DatagramSocket()) {
            socket.setSoTimeout(300);
            long start = System.nanoTime();
            long asked = -1500;
            for (long now = 0; now < 3500; now = (System.nanoTime() - start) / 1_000_000) {
                if (now - asked >= 1500) {
                    asked = now;
                    for (String host : hosts) {
                        if (found.contains(host)) continue;
                        try {
                            socket.send(new DatagramPacket(hello, hello.length, InetAddress.getByName(host), port));
                        } catch (IOException e) {
                            // Nobody at this address.
                        }
                    }
                }
                DatagramPacket answer = new DatagramPacket(new byte[1024], 1024);
                try {
                    socket.receive(answer);
                } catch (SocketTimeoutException e) {
                    continue;
                }
                Packet said = parse(Arrays.copyOf(answer.getData(), answer.getLength()));
                if (said == null || (said.command != OK && said.command != NOT_ALLOWED)) continue;
                byte[] bye = packet(EXIT, said.session, 1, new byte[0]);
                socket.send(new DatagramPacket(bye, bye.length, answer.getSocketAddress()));
                found.add(answer.getAddress().getHostAddress());
            }
        } catch (IOException e) {
            // No network.
        }
    }

    /** key: the Comm Key set in the machine, 0 when it has none. */
    static ZkMachine connect(String host, int port, int key) throws IOException {
        InetSocketAddress address = new InetSocketAddress(host, port);
        IOException problem;
        Socket socket = new Socket();
        try {
            socket.connect(address, KNOCK_MS);
            return hello(new ZkMachine(socket, null, address), key);
        } catch (NeedsKey e) {
            throw e;
        } catch (IOException e) {
            problem = e;
            socket.close();
        }
        try {
            return hello(new ZkMachine(null, new DatagramSocket(), address), key);
        } catch (SocketTimeoutException e) {
            throw problem;
        }
    }

    private static ZkMachine hello(ZkMachine machine, int key) throws IOException {
        try {
            Packet answer = machine.ask(CONNECT, new byte[0]);
            machine.session = answer.session;
            if (answer.command == NOT_ALLOWED) answer = machine.ask(LOGIN, scramble(key, machine.session));
            if (answer.command == NOT_ALLOWED) throw new NeedsKey();
            if (answer.command != OK) throw new IOException("refused " + answer.command);
            return machine;
        } catch (IOException e) {
            machine.shut();
            throw e;
        }
    }

    // ---- what the screen needs ----------------------------------------------------

    /** One of the machine's settings, or "" when it does not have it. */
    String option(String name) throws IOException {
        String value = setting(name);
        return value == null ? "" : value;
    }

    /** Null: this model does not know the setting. */
    String setting(String name) throws IOException {
        Packet answer = ask(OPTION, (name + "\0").getBytes(StandardCharsets.US_ASCII));
        if (answer.command != OK) return null;
        String text = text(answer.data);
        return text.substring(text.indexOf('=') + 1).trim();
    }

    /** Follow with useSettings(). */
    boolean set(String name, String value) throws IOException {
        return ask(SET_OPTION, (name + "=" + value + "\0").getBytes(StandardCharsets.US_ASCII)).command == OK;
    }

    void useSettings() throws IOException {
        ask(USE_OPTIONS, new byte[0]);
    }

    /** The machine is away for a minute; this connection is over. */
    void restart() throws IOException {
        try {
            ask(RESTART, new byte[0]);
        } catch (IOException e) {
            // Many are gone before they answer.
        }
        shut();
    }

    String version() throws IOException {
        Packet answer = ask(VERSION, new byte[0]);
        return answer.command == OK ? text(answer.data) : "";
    }

    /** The machine's clock, "yyyy-MM-dd HH:mm:ss", or "". */
    String time() throws IOException {
        Packet answer = ask(TIME, new byte[0]);
        if (answer.command != OK || answer.data.length < 4) return "";
        long t = little(answer.data).getInt(0) & 0xffffffffL;
        long day = t / 86400;
        return String.format(Locale.US, "%04d-%02d-%02d %02d:%02d:%02d",
                2000 + day / 31 / 12, day / 31 % 12 + 1, day % 31 + 1, t / 3600 % 24, t / 60 % 60, t % 60);
    }

    /** { people, fingerprints, saved punches } and, when it says so, the most it can hold of each; or null. */
    int[] counts() throws IOException {
        Packet answer = ask(COUNTS, new byte[0]);
        if (answer.command != OK || answer.data.length < 36) return null;
        ByteBuffer data = little(answer.data);
        if (answer.data.length < 68) return new int[] {data.getInt(16), data.getInt(24), data.getInt(32)};
        return new int[] {data.getInt(16), data.getInt(24), data.getInt(32), data.getInt(60), data.getInt(56), data.getInt(64)};
    }

    /** False: the machine refused (many have no lock). */
    boolean unlock(int seconds) throws IOException {
        return ask(UNLOCK, ByteBuffer.allocate(4).order(ByteOrder.LITTLE_ENDIAN).putInt(seconds * 10).array()).command == OK;
    }

    /** Asks to be told of every finger from now on; they arrive during poll() and the other questions. */
    boolean listen(Punches listener) throws IOException {
        this.listener = listener;
        return ask(EVENT, new byte[] {1, 0, 0, 0}).command == OK; // 1: punches only
    }

    /** Waits a moment for news. Throws when the machine is gone. */
    void poll(int ms) throws IOException {
        try {
            Packet packet = read(ms);
            if (packet.command == EVENT) news(packet.data);
        } catch (SocketTimeoutException e) {
            // Nothing happened.
        }
    }

    @Override
    public void close() {
        try {
            send(EXIT, new byte[0]);
        } catch (IOException e) {
            // It is gone already.
        }
        shut();
    }

    private void shut() {
        try {
            if (tcp != null) tcp.close();
        } catch (IOException e) {
            // Closed anyway.
        }
        if (udp != null) udp.close();
    }

    // ---- the language ---------------------------------------------------------------

    private void news(byte[] data) throws IOException {
        // Every piece of news must be acknowledged, or the machine stops telling.
        write(packet(OK, session, 0, new byte[0]));
        for (int at = 0; data.length - at >= 10; ) {
            int left = data.length - at;
            // How long one punch is depends on the model.
            int size = left >= 52 ? 52 : left == 37 ? 37 : left >= 36 ? 36 : left >= 32 ? 32 : left >= 14 ? 14 : left >= 12 ? 12 : 10;
            int name = size >= 32 ? 24 : size == 12 ? 4 : 2;
            ByteBuffer one = little(Arrays.copyOfRange(data, at, at + size));
            String pin = name == 24 ? text(Arrays.copyOf(one.array(), 24)) : name == 4 ? String.valueOf(one.getInt(0) & 0xffffffffL) : String.valueOf(one.getShort(0) & 0xffff);
            int t = name + 2;
            byte[] b = one.array();
            if (!pin.isEmpty()) {
                listener.punched(pin, String.format(Locale.US, "%04d-%02d-%02d %02d:%02d:%02d", 2000 + b[t], b[t + 1], b[t + 2], b[t + 3], b[t + 4], b[t + 5]));
            }
            at += size;
        }
    }

    private Packet ask(int command, byte[] data) throws IOException {
        for (int left = udp == null ? 1 : 2; ; left--) { // a UDP question may get lost
            send(command, data);
            long until = System.nanoTime() + ANSWER_MS * 1_000_000L;
            try {
                while (true) {
                    int ms = (int) ((until - System.nanoTime()) / 1_000_000);
                    if (ms <= 0) throw new SocketTimeoutException();
                    Packet answer = read(ms);
                    if (answer.command != EVENT) return answer;
                    news(answer.data);
                }
            } catch (SocketTimeoutException e) {
                if (left <= 1) throw e;
            }
        }
    }

    private void send(int command, byte[] data) throws IOException {
        write(packet(command, session, command == CONNECT ? 0 : ++count & 0xffff, data));
    }

    private void write(byte[] packet) throws IOException {
        if (udp != null) {
            udp.send(new DatagramPacket(packet, packet.length, address));
            return;
        }
        ByteBuffer framed = ByteBuffer.allocate(8 + packet.length).order(ByteOrder.LITTLE_ENDIAN);
        framed.putInt(0x7d825050).putInt(packet.length).put(packet);
        tcp.getOutputStream().write(framed.array());
    }

    private Packet read(int ms) throws IOException {
        long until = System.nanoTime() + ms * 1_000_000L;
        while (true) {
            Packet whole = null;
            if (tcp != null && unread.length >= 8) {
                int length = little(unread).getInt(4);
                if (little(unread).getInt(0) != 0x7d825050 || length < 8 || length > 100_000) throw new IOException("not a ZKTeco machine");
                if (unread.length >= 8 + length) {
                    whole = parse(Arrays.copyOfRange(unread, 8, 8 + length));
                    unread = Arrays.copyOfRange(unread, 8 + length, unread.length);
                }
            }
            if (whole != null) return whole;
            int left = (int) ((until - System.nanoTime()) / 1_000_000);
            if (left <= 0) throw new SocketTimeoutException();
            byte[] part = new byte[4096];
            if (udp != null) {
                udp.setSoTimeout(left);
                DatagramPacket packet = new DatagramPacket(part, part.length);
                udp.receive(packet);
                whole = parse(Arrays.copyOf(part, packet.getLength()));
                if (whole != null && packet.getAddress().equals(address.getAddress())) return whole;
                continue;
            }
            tcp.setSoTimeout(left);
            int n = tcp.getInputStream().read(part);
            if (n < 0) throw new IOException("closed");
            int had = unread.length;
            unread = Arrays.copyOf(unread, had + n);
            System.arraycopy(part, 0, unread, had, n);
        }
    }

    private static byte[] packet(int command, int session, int count, byte[] data) {
        ByteBuffer packet = ByteBuffer.allocate(8 + data.length).order(ByteOrder.LITTLE_ENDIAN);
        packet.putShort((short) command).putShort((short) 0).putShort((short) session).putShort((short) count).put(data);
        byte[] bytes = packet.array();
        long sum = 0;
        for (int i = 0; i < bytes.length; i++) sum += (long) (bytes[i] & 0xff) << (i % 2 * 8);
        while (sum > 0xffff) sum = (sum & 0xffff) + (sum >> 16);
        packet.putShort(2, (short) ~sum);
        return bytes;
    }

    private static Packet parse(byte[] bytes) {
        if (bytes.length < 8) return null;
        Packet packet = new Packet();
        packet.command = little(bytes).getShort(0) & 0xffff;
        packet.session = little(bytes).getShort(4) & 0xffff;
        packet.data = Arrays.copyOfRange(bytes, 8, bytes.length);
        return packet;
    }

    /** The Comm Key the way the machine wants to hear it. */
    static byte[] scramble(int key, int session) {
        int k = Integer.reverse(key) + session;
        byte[] b = ByteBuffer.allocate(4).order(ByteOrder.LITTLE_ENDIAN).putInt(k).array();
        int ticks = 50;
        return new byte[] {
            (byte) (b[2] ^ 'S' ^ ticks), (byte) (b[3] ^ 'O' ^ ticks), (byte) ticks, (byte) (b[1] ^ 'K' ^ ticks),
        };
    }

    private static ByteBuffer little(byte[] bytes) {
        return ByteBuffer.wrap(bytes).order(ByteOrder.LITTLE_ENDIAN);
    }

    private static String text(byte[] bytes) {
        int end = 0;
        while (end < bytes.length && bytes[end] != 0) end++;
        return new String(bytes, 0, end, StandardCharsets.UTF_8);
    }
}
